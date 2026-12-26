const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Point } = require("lumine");
const fs = require("fs");
const path = require("path");

const highlightsPath = path.join(__dirname, "../..", "grammars", "snakemake-python-highlights.scm");

const FIXTURE_ROWS = 12462;
const COMMENT_ROWS = 9163;
const FIELDS_PER_CLASS = 96;

function buildCtypesFixture() {
  const lines = ["from ctypes import Structure, c_int"];
  let fieldIndex = 0;
  let classIndex = 0;

  while (fieldIndex < COMMENT_ROWS) {
    const fieldCount = Math.min(FIELDS_PER_CLASS, COMMENT_ROWS - fieldIndex);
    lines.push(`class C${classIndex}(Structure):`);
    lines.push("  _fields_ = [");
    for (let memberIndex = 0; memberIndex < fieldCount; memberIndex++, fieldIndex++) {
      lines.push(
        `    ("member_${classIndex}_${memberIndex}", c_int),  # generated field ${fieldIndex}`,
      );
    }
    lines.push("  ]");
    lines.push(`instance_${classIndex} = C${classIndex}()`);
    classIndex++;
  }

  while (lines.length < FIXTURE_ROWS) {
    lines.push(`PADDING_${String(lines.length).padStart(5, "0")} = 0`);
  }
  return lines.join("\r\n");
}

describe("Snakemake Python highlights", () => {
  let editor;
  let languageMode;

  beforeEach(async () => {
    await lumine.packages.activatePackage("language-snakemake");
  });

  afterEach(() => editor?.destroy());

  async function setUp(text) {
    editor = await lumine.workspace.open("highlights.smk");
    editor.setText(text);
    languageMode = editor.getBuffer().getLanguageMode();
    await languageMode.ready;
    await languageMode.atTransactionEnd();
  }

  function columnFor(row, text, occurrence = 0) {
    const line = editor.lineTextForBufferRow(row);
    let column = -1;
    for (let index = 0; index <= occurrence; index++) column = line.indexOf(text, column + 1);
    assert.notEqual(column, -1);
    return column;
  }

  function scopesAt(row, text, occurrence = 0) {
    return editor
      .scopeDescriptorForBufferPosition([row, columnFor(row, text, occurrence)])
      .getScopesArray();
  }

  async function rawCaptures(startRow, endRow) {
    const options =
      startRow == null
        ? undefined
        : {
            startPosition: new Point(startRow, 0),
            endPosition: new Point(endRow, 0),
          };
    const query = await editor.getGrammar().getQuery("highlightsQuery");
    const root = editor.getBuffer().getLanguageMode().rootLanguageLayer.tree.rootNode;
    // Classification predicates also capture the short opening delimiter.
    // These helper captures produce no scope; keep the visible-scope budget
    // independent of the internal text used to classify a string.
    return query.captures(root, options).filter(({ name }) => !name.startsWith("_IGNORE_."));
  }

  it("keeps unbounded Python containers leaf-rooted", () => {
    const querySource = fs.readFileSync(highlightsPath, "utf8");
    assert.doesNotMatch(
      querySource,
      /\((?:argument_list|dictionary|list|list_comprehension|parameters|subscript|tuple|type_parameter)\s*\n\s*(?:"|\(pair)/,
    );
    assert.ok(querySource.includes("(#is? test.childOfType argument_list)"));
    assert.ok(querySource.includes("(#is? test.childOfType dictionary)"));
    assert.ok(!querySource.includes("(string_content (escape_sequence)"));
    assert.ok(querySource.includes("(#is? test.childOfType string_content)"));
  });

  it("preserves strings, calls, collections, and subscript scopes", async () => {
    await setUp(`plain = "value"
raw = r'value'
formatted = f"""value {plain}"""
items = [value for value in values]
result = obj[0]
len(result)
wrapper(len)
obj.__len__(result)
wrapper(__len__)`);

    assert.ok(scopesAt(0, '"', 0).includes("punctuation.definition.string.begin.snakemake"));
    assert.ok(scopesAt(0, '"', 1).includes("punctuation.definition.string.end.snakemake"));
    assert.ok(scopesAt(1, "r'").includes("storage.type.string.snakemake"));
    assert.ok(scopesAt(2, "{").includes("punctuation.section.embedded.begin.snakemake"));
    assert.ok(
      scopesAt(3, "[").includes("punctuation.definition.list.begin.bracket.square.snakemake"),
    );
    assert.ok(
      scopesAt(4, "[").includes("punctuation.definition.subscript.begin.bracket.square.snakemake"),
    );
    assert.ok(scopesAt(5, "len").includes("support.function.builtin.snakemake"));
    assert.ok(!scopesAt(6, "len").includes("support.function.builtin.snakemake"));
    assert.ok(scopesAt(7, "__len__").includes("support.function.magic.snakemake"));
    assert.ok(!scopesAt(8, "__len__").includes("support.function.magic.snakemake"));
  });

  it("keeps raw capture counts bounded for a large CRLF Python region", async () => {
    const fixture = buildCtypesFixture();
    assert.equal(fixture.split("\r\n").length, FIXTURE_ROWS);
    await setUp(fixture);

    // The renderer never asks for the full file. Leaf-rooted candidates make
    // that diagnostic count larger, but keep tile cost independent of a
    // collection that began thousands of rows before the viewport.
    assert.ok((await rawCaptures()).length <= 220000);
    assert.ok((await rawCaptures(3, 76)).length <= 1650);
    assert.ok((await rawCaptures(3, 9)).length <= 140);
  });

  it("keeps tile query work bounded inside a large dictionary parent", async () => {
    const lines = ["mapping = {"];
    for (let index = 0; index < 6000; index++) lines.push(`  "key_${index}": ${index},`);
    lines.push("}");
    await setUp(lines.join("\r\n"));

    assert.ok((await rawCaptures(3000, 3006)).length <= 64);
  });

  it("keeps escapes local inside a large triple-quoted string", async () => {
    const lines = ['value = """'];
    for (let index = 0; index < 6000; index++) lines.push(`  \\nvalue_${index}`);
    lines.push('"""');
    await setUp(lines.join("\r\n"));

    assert.ok(scopesAt(3000, "\\n").includes("constant.character.escape.snakemake"));
    const captures = (await rawCaptures(3000, 3006)).filter(
      ({ name }) => name === "constant.character.escape.snakemake",
    );
    assert.equal(captures.length, 6);
    assert.equal(
      captures.every(({ node }) => node.startPosition.row >= 3000 && node.startPosition.row < 3006),
      true,
    );
  });
});

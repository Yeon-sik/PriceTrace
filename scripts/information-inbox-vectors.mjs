// The TypeScript intake and PGlite must see the same wire text and expected outcome.
export function priceTraceInboxVectors(cases, rawCases) {
  const vectors = [];
  for (const { name, record } of cases.accepted) {
    vectors.push({ name, text: JSON.stringify(record), expected: record.owner_app === "pricetrace" ? "accept" : "foreign-owner" });
  }
  for (const { name, owner, text } of rawCases.accepted) {
    vectors.push({ name, text, expected: owner === "pricetrace" ? "accept" : "foreign-owner" });
  }
  // Retarget invalid fixtures so an unrelated owner mismatch cannot mask the defect.
  for (const { name, record } of cases.rejected) {
    const local = { ...record, owner_app: "pricetrace" };
    if (record.record_type?.startsWith(`${record.owner_app}.`)) {
      local.record_type = record.record_type.replace(/^[^.]+/, "pricetrace");
    }
    vectors.push({ name, text: JSON.stringify(local), expected: "reject" });
  }
  for (const { name, owner, text } of rawCases.rejected) {
    // Never parse the duplicate-key cases before the validator sees them.
    const local = text.replace(`"owner_app":"${owner}"`, '"owner_app":"pricetrace"')
      .replace(`"record_type":"${owner}.observation"`, '"record_type":"pricetrace.observation"');
    vectors.push({ name, text: local, expected: "duplicate-key" });
  }
  return vectors;
}

export function priceTraceBoundaryVectors(sample) {
  const wire = JSON.stringify(sample);
  // The fixture contains non-ASCII text. Padding a valid record isolates the byte limit.
  const full = wire + " ".repeat(1024 * 1024 - Buffer.byteLength(wire, "utf8"));
  function withDepth(depth) {
    // The root, fields array and field object already account for three containers.
    let value = null;
    for (let level = 3; level < depth; level++) value = [value];
    return JSON.stringify({ ...sample, fields: [{ key: "depth", value_type: "json", value }] });
  }
  return [
    { name: "utf8-1-mib", text: full, expected: "accept" },
    { name: "utf8-1-mib-plus-one", text: full + " ", expected: "reject" },
    { name: "depth-64", text: withDepth(64), expected: "accept" },
    { name: "depth-65", text: withDepth(65), expected: "reject" },
    { name: "title-200", text: JSON.stringify({ ...sample, title: "한".repeat(200) }), expected: "accept" },
    { name: "title-201", text: JSON.stringify({ ...sample, title: "한".repeat(201) }), expected: "reject" },
    { name: "title-tab", text: JSON.stringify({ ...sample, title: "\t" }), expected: "reject" },
    { name: "title-blank-mixed", text: JSON.stringify({ ...sample, title: " \t\n\u3000" }), expected: "reject" },
    { name: "title-100-supplementary", text: JSON.stringify({ ...sample, title: "🌱".repeat(100) }), expected: "accept" },
    { name: "title-101-supplementary", text: JSON.stringify({ ...sample, title: "🌱".repeat(101) }), expected: "reject" },
  ];
}

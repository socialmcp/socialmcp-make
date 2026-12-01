// Checks an output bundle against a module's interface: every key is declared, and values
// have the declared type (dates are ISO strings, uintegers are whole numbers, and so on).
export function checkAgainstInterface(where, value, fields, report) {
  if (value === null || value === undefined) return
  const byName = Object.fromEntries(fields.map((f) => [f.name, f]))
  for (const [k, v] of Object.entries(value)) {
    const f = byName[k]
    if (!f) { report(where, `output key "${k}" is not in the interface`); continue }
    checkValue(`${where}.${k}`, v, f, report)
  }
}
export function checkValue(where, v, f, report) {
  if (v === null || v === undefined) return
  const bad = (t) => report(where, `expected ${t}, got ${JSON.stringify(v).slice(0, 80)}`)
  switch (f.type) {
    case 'text': case 'url': if (typeof v !== 'string') bad(f.type); break
    case 'date': if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) bad('ISO date'); break
    case 'uinteger': if (!Number.isInteger(v) || v < 0) bad('uinteger'); break
    case 'number': if (typeof v !== 'number') bad('number'); break
    case 'boolean': if (typeof v !== 'boolean') bad('boolean'); break
    case 'array':
      if (!Array.isArray(v)) return bad('array')
      if (f.spec?.type === 'collection') v.forEach((item, i) => checkAgainstInterface(`${where}[${i + 1}]`, item, f.spec.spec, report))
      else if (f.spec?.type) v.forEach((item, i) => checkValue(`${where}[${i + 1}]`, item, f.spec, report))
      break
    case 'collection':
      if (typeof v !== 'object' || Array.isArray(v)) return bad('collection')
      if (f.spec) checkAgainstInterface(where, v, f.spec, report)
      break
  }
}


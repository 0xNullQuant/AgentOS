import { readFileSync } from 'node:fs'

const text = readFileSync(0, 'utf8')
const headings = text.split('\n').filter(line => /^#+ /.test(line)).length
console.log(JSON.stringify({ headings }))

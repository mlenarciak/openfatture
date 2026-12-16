export type Example = 'who' | 'list';
export type Language = 'curl' | 'Node.js';

/** Only public identifiers can be interpolated. The server enforces the explicit test mode even if an operator
 * loads the wrong key. Pass the Authorization header via stdin to keep it out of curl's command line. */
export function sample(origin: string, company: string, example: Example, language: Language) {
  const invoices = example === 'list';
  if (!URL.canParse(origin)) return;
  const base = new URL(origin);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
  const target = base.origin + base.pathname.replace(/\/+$/, '');
  if (!(base.protocol === 'https:' || (base.protocol === 'http:' && local)) ||
    base.username || base.password || base.search || base.hash ||
    !/^[a-zA-Z0-9_-]+$/.test(company) || !/^[\w.:\-\/[\]]+$/.test(target)) return;
  const url = target + (invoices ? '/v1/invoices?limit=1' : '/v1/me');
  if (language === 'curl') {
    const headers = invoices ? `  -H 'OpenFatture-Mode: test' \\\n  -H 'OpenFatture-Company: ${company}' \\\n` : '';
    return `printf 'Authorization: Bearer %s\\n' \\
  "\${OPENFATTURE_API_KEY:?}" |
curl -qfsS -H @- \\
${headers}  '${url}'`;
  }
  const headers = invoices ? `\n    'OpenFatture-Mode': 'test',\n    'OpenFatture-Company': '${company}',` : '';
  return `const key = process.env.OPENFATTURE_API_KEY
if (!key) throw Error('OPENFATTURE_API_KEY')
const res = await fetch('${url}', {
  redirect: 'error',
  headers: {
    Authorization: 'Bearer ' + key,${headers}
  },
})
if (!res.ok) throw Error(String(res.status))
const body = await res.json()
console.log(${invoices ? 'body.data.map(row => row.id)' : 'body.credential'})`;
}

// Only in the check build: goes through the app like a person would and saves what happened as a note, with the app itself.
if (location.hostname === '127.0.0.1') addEventListener('load', async () => {
  const report = { errors: [], agent: navigator.userAgent, step: 'start' }, wait = (ms) => new Promise((r) => setTimeout(r, ms)), $ = (s) => document.querySelector(s)
  addEventListener('error', (e) => report.errors.push(String(e.message))); addEventListener('unhandledrejection', (e) => report.errors.push('promise: ' + (e.reason?.message ?? e.reason))); addEventListener('securitypolicyviolation', (e) => report.errors.push(`rules: ${e.violatedDirective} ${e.blockedURI}`))
  const until = async (f, what) => { report.step = what; for (const t = Date.now(); Date.now() - t < 20000;) { if (f()) return; await wait(80) } throw Error('waited too long for ' + what) }
  const press = (text) => { const b = [...document.querySelectorAll('button,a')].filter((b) => b.textContent.trim() === text && b.offsetParent).at(-1); if (!b) throw Error('no button ' + text); b.click() }
  const put = () => fetch('/api/note', { method: 'POST', headers: { 'x-agentlore-key': BOOT.key, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Check report', body: 'REPORT ' + JSON.stringify(report) }) })
  try {
    await until(() => $('.start'), 'the first page'); press('Choose another folder'); await until(() => /Picked folder$/.test($('input[name=folder]').value), 'the chosen folder'); $('input[name=name]').value = 'Corner bakery'; press('Start this project')
    await until(() => $('.hint'), 'the new project'); press('Connect an agent'); await until(() => $('.agent'), 'the agents'); press('Connect'); await until(() => /is connected/.test($('#said').textContent), 'the connection'); report.said = $('#said').textContent
    location.hash = '#/decisions'; await wait(300); press('Write something down'); await until(() => $('#form[open]'), 'the form'); $('#form input').value = 'Take cards at the counter'; $('#form textarea').value = 'Half the customers asked.'; press('Save'); await until(() => [...document.querySelectorAll('a.title')].some((a) => a.textContent === 'Take cards at the counter'), 'the decision')
    location.hash = '#/now'; await wait(300); report.done = true
  } catch (e) { report.failed = `${report.step}: ${e.message}` }
  await put()
})

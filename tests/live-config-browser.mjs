import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomBytes, randomInt} from 'node:crypto'
import {existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const playwrightPath = process.env.PLAYWRIGHT_MODULE
assert.ok(playwrightPath, 'Set PLAYWRIGHT_MODULE to the Playwright entry module.')
const {chromium} = await import(pathToFileURL(playwrightPath).href)

const repoRoot = resolve(import.meta.dirname, '..')
const uiDir = resolve(repoRoot, 'web')
const work = mkdtempSync(join(tmpdir(), 'bassin-live-cfg-'))
const wwwDir = join(work, 'www')
const cfgDir = join(work, 'config')
mkdirSync(join(wwwDir, 'pool'), {recursive: true})
mkdirSync(join(wwwDir, 'users'), {recursive: true})
mkdirSync(cfgDir, {recursive: true})

const configPath = join(cfgDir, 'ckpool.conf')
const triggerPath = join(cfgDir, '.reload-trigger')
const sessionSecret = randomBytes(16).toString('hex')

writeFileSync(
	configPath,
	JSON.stringify(
		{
			btcd: [{url: '127.0.0.1:1', auth: 'umbrel', pass: 'top-secret-password', notify: true}],
			zmqblock: 'tcp://127.0.0.1:28332',
			ipcmining: '/bitcoin/node.sock',
			btcsig: '/mined by Bassin on Umbrel/',
			mindiff: 1,
			startdiff: 42,
			maxdiff: 0,
			logdir: '/www',
		},
		null,
		2,
	) + '\n',
)
writeFileSync(
	join(wwwDir, 'pool/pool.status'),
	[
		JSON.stringify({runtime: 120, lastupdate: Math.floor(Date.now() / 1000), Users: 1, Workers: 1, Idle: 0, Disconnected: 0}),
		JSON.stringify({hashrate1m: '1.2T', hashrate5m: '1.2T', hashrate15m: '1.2T', hashrate1hr: '1.2T', hashrate6hr: '1.2T', hashrate1d: '1.2T', hashrate7d: '1.2T'}),
		JSON.stringify({diff: 42, accepted: 420, rejected: 0, bestshare: 999, SPS1m: 1, SPS5m: 1, SPS15m: 1, SPS1h: 1}),
	].join('\n') + '\n',
)
writeFileSync(join(wwwDir, 'pool/version.json'), JSON.stringify({software: 'ckpool', version: '1.2.0'}) + '\n')
writeFileSync(join(wwwDir, 'ckpool.log'), '[2026-11-22 18:00:00.000] CKPool started\n')

function acknowledge() {
	const info = statSync(configPath, {bigint: true})
	writeFileSync(join(wwwDir, 'pool/.applied-config'), JSON.stringify(`${info.ino}:${info.mtimeNs}`))
}
acknowledge()
const port = randomInt(18080, 19080)
const pythonBin = process.env.PYTHON || '/usr/bin/python3'
const server = spawn(
	pythonBin,
	[
		resolve(repoRoot, 'scripts/bassin-server.py'),
		'--host',
		'127.0.0.1',
		'--port',
		String(port),
		'--ui-dir',
		uiDir,
		'--www-dir',
		wwwDir,
		'--config',
		configPath,
		'--config-token',
		sessionSecret,
	],
	{stdio: 'pipe'},
)

async function waitForServer(url) {
	for (let i = 0; i < 40; i++) {
		try {
			const res = await fetch(`${url}/health`)
			if (res.ok) return
		} catch {}
		await new Promise((r) => setTimeout(r, 150))
	}
	throw new Error('bassin-server.py did not start in time')
}

let browser
try {
	const baseUrl = `http://127.0.0.1:${port}`
	await waitForServer(baseUrl)

	browser = await chromium.launch({
		executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
		args: ['--no-sandbox'],
	})
	const context = await browser.newContext({viewport: {width: 1280, height: 900}})
	const page = await context.newPage()
	const pageErrors = []
	page.on('pageerror', (e) => pageErrors.push(e.message))
	const warnings = []
	let accept = false
	page.on('dialog', (dialog) => {
		warnings.push(dialog.message())
		return accept ? dialog.accept() : dialog.dismiss()
	})

	// 1. Settings starts locked (401) until unlocked with Bearer token.
	await page.goto(`${baseUrl}/#/settings`, {waitUntil: 'networkidle'})
	await page.getByTestId('config-auth-gate').waitFor()

	// Logs tab stays accessible even while Settings is locked.
	await page.getByRole('tab', {name: 'Logs'}).click()
	await page.getByText('CKPool started').waitFor()

	// Unlock with valid token.
	await page.getByRole('tab', {name: 'Mining'}).click()
	await page.getByLabel('Bassin config password').fill(sessionSecret)
	await page.getByRole('button', {name: 'Unlock Settings'}).click()
	await page.getByTestId('live-config-status').waitFor()
	assert.match(await page.getByTestId('live-config-status').textContent(), /Live · Connected/)
	assert.equal(await page.getByText('Before saving').count(), 0)

	// An editor in another tab must not overwrite a newer save.
	const second = await page.context().newPage()
	await second.goto(`${baseUrl}/#/settings`, {waitUntil: 'networkidle'})
	await second.getByLabel('Bassin config password').fill(sessionSecret)
	await second.getByRole('button', {name: 'Unlock Settings'}).click()
	await second.locator('#field-startdiff').fill('50')

	// 2. Toggle Stratum V2 ON -> must NOT auto-save before explicit Save click!
	await page.getByRole('tab', {name: 'Stratum V2'}).click()
	await page.getByRole('switch', {name: 'Enable Stratum V2 Mining'}).click()
	await page.waitForTimeout(800)
	const beforeSave = JSON.parse(readFileSync(configPath, 'utf8'))
	assert.equal(beforeSave.sv2url, undefined)
	assert.equal(existsSync(triggerPath), false)

	// 3. Explicit Save (no restart) writes config, preserves RPC password, and does NOT write .reload-trigger!
	await page.getByRole('button', {name: 'Save', exact: true}).click()
	await page.waitForFunction(
		() => document.querySelector('[data-testid="live-config-status"]')?.textContent?.includes('Saved to ckpool.conf'),
		null,
		{timeout: 5000},
	)
	const afterSave = JSON.parse(readFileSync(configPath, 'utf8'))
	assert.deepEqual(afterSave.sv2url, ['0.0.0.0:3336'])
	assert.deepEqual(afterSave.serverurl, ['0.0.0.0:3333'])
	assert.equal(afterSave.btcd[0].pass, 'top-secret-password')
	assert.equal(existsSync(triggerPath), false)

	await second.getByRole('button', {name: 'Save', exact: true}).click()
	await second.getByText(/Settings changed elsewhere/).waitFor({timeout: 5000})
	assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).startdiff, 42)
	await second.close()
	const savedInode = statSync(configPath).ino
	const sv2 = await (await fetch(baseUrl + '/pool/sv2.json')).json()
	assert.equal(sv2.enabled, false)
	assert.equal(sv2.pendingRestart, true)
	await page.reload({waitUntil: 'networkidle'})
	const restart = page.getByRole('button', {name: 'Save & Restart Pool'})
	await page.getByText(/Saved to ckpool.conf/).first().waitFor()
	assert.ok(await restart.isEnabled())
	await restart.click()
	assert.match(warnings.at(-1), /1 active worker/)
	assert.equal(existsSync(triggerPath), false)

	// A short landscape viewport must allow scrolling to the action buttons.
	await page.setViewportSize({width: 844, height: 390})
	await restart.scrollIntoViewIfNeeded()
	await restart.click({trial: true, timeout: 5000})
	await page.setViewportSize({width: 390, height: 844})
	await page.route('**/pool/pool.status', (route) => route.fulfill({status: 503, body: 'unavailable'}))
	await page.reload({waitUntil: 'networkidle'})
	await restart.click()
	assert.match(warnings.at(-1), /Worker count unavailable/)
	assert.equal(existsSync(triggerPath), false)
	accept = true

	// 4. Explicit Save & Restart Pool triggers .reload-trigger (after confirming active workers).
	await page.getByRole('button', {name: 'Save & Restart Pool'}).click()
	await page.waitForFunction(
		() => document.querySelector('[data-testid="live-config-status"]')?.textContent?.includes('restart triggered'),
		null,
		{timeout: 5000},
	)
	assert.equal(existsSync(triggerPath), true)
	assert.equal(statSync(configPath).ino, savedInode)
	acknowledge()
	await page.getByText('CKPool confirmed the saved configuration').waitFor({timeout: 16000})
	assert.equal(await restart.isEnabled(), false)

	// Changing RPC identity requires a replacement password, which clears on save.
	await page.getByRole('tab', {name: 'Bitcoin Node'}).click()
	await page.locator('#node-url').fill('127.0.0.1:2')
	const save = page.getByRole('button', {name: 'Save', exact: true})
	assert.equal(await save.isEnabled(), false)
	await page.locator('#node-pass').fill('replacement-fixture')
	await save.click()
	await page.getByText(/Saved to ckpool.conf/).first().waitFor()
	assert.equal(await page.locator('#node-pass').inputValue(), '')
	assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).btcd[0].pass, 'replacement-fixture')

	// 5. Lock button clears session token and returns to auth gate.
	await page.getByRole('button', {name: 'Lock'}).click()
	await page.getByTestId('config-auth-gate').waitFor()

	assert.deepEqual(pageErrors, [])
	console.log('Hardened live config browser test passed!')
} finally {
	await browser?.close()
	server.kill('SIGTERM')
	rmSync(work, {recursive: true, force: true})
}

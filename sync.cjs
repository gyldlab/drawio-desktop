const fs = require('fs')
const path = require('path')

const appjsonpath = path.join(__dirname, 'package.json')
const lockjsonpath = path.join(__dirname, 'package-lock.json')
const disableUpdatePath = path.join(__dirname, 'src/main', 'disableUpdate.js')
const versionPath = path.join(__dirname, 'drawio', 'VERSION')

if (!fs.existsSync(versionPath))
{
	console.error('Error: drawio/VERSION not found. Did you clone with --recursive or run git submodule update --init?')
	process.exit(1)
}

let ver = fs.readFileSync(versionPath, 'utf8').trim()
//let ver = '14.1.5' // just to test autoupdate

if (!/^\d+\.\d+\.\d+$/.test(ver))
{
	console.error('Error: drawio/VERSION contains invalid version: "' + ver + '"')
	process.exit(1)
}

// Read and validate both metadata documents before modifying either.
const appSource = fs.readFileSync(appjsonpath, 'utf8')
const lockSource = fs.readFileSync(lockjsonpath, 'utf8')
const pj = JSON.parse(appSource.replace(/^\uFEFF/, ''))
const lock = JSON.parse(lockSource.replace(/^\uFEFF/, ''))
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const lockRoot = isObject(lock) && isObject(lock.packages) ? lock.packages[''] : null

if (!isObject(pj) || typeof pj.name !== 'string' || pj.name.trim() === '' ||
	!isObject(lockRoot) || lock.name !== pj.name || lockRoot.name !== pj.name)
{
	console.error('Error: package-lock.json does not describe this application')
	process.exit(1)
}

function writeJson(file, value, original)
{
	const eol = original.includes('\r\n') ? '\r\n' : '\n'
	const trailing = original.endsWith('\n') ? eol : ''
	const bom = original.startsWith('\uFEFF') ? '\uFEFF' : ''
	fs.writeFileSync(file, bom + JSON.stringify(value, null, 2).replace(/\n/g, eol) + trailing, 'utf8')
}

// Synchronize only version metadata; never resolve or replace dependencies here.
// Leave the reviewed bytes alone when the editor version already matches.
if (pj.version !== ver)
{
	pj.version = ver
	writeJson(appjsonpath, pj, appSource)
}

if (lock.version !== ver || lockRoot.version !== ver)
{
	lock.version = ver
	lockRoot.version = ver
	writeJson(lockjsonpath, lock, lockSource)
}

// Preserve the existing update-mode selection and avoid an unnecessary rewrite.
const updateSource = 'export function disableUpdate() { return ' + (process.argv[2] == 'disableUpdate'? 'true' : 'false') + ';}'
if (!fs.existsSync(disableUpdatePath) || fs.readFileSync(disableUpdatePath, 'utf8') !== updateSource)
{
	fs.writeFileSync(disableUpdatePath, updateSource, 'utf8')
}

// Ordinary standalone draw.io export smoke. No browser viewer or production helper
// is used as an oracle. Run with Bun and an already installed Electron:
// bun src/test/standalone-export-smoke.cjs --electron <exe> --app-root <checkout> --output-root <existing-dir>
// The app root must be the real, clean desktop checkout with its pinned editor
// checked out and existing dependencies. Output and profiles are retained.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// Filesystem, path, assertions and compression use Bun's built-in
// compatibility layer; no separate Node executable is started.
const {inflateSync, inflateRawSync} = require('node:zlib');

if (typeof Bun === 'undefined')
{
	throw new Error('Run the standalone export smoke with Bun');
}
const crc32 = bytes => Bun.hash.crc32(bytes);

const timeoutMs = 45000;
const pageWidth = 420;
const pages = [
	{id: 'overview', name: 'Overview', label: 'Overview Caf\u00e9', fill: '#e63535', w: 80, h: 240},
	{id: 'details', name: 'Details', label: 'Details \u03a9 \u65e5\u672c\u8a9e \u{1f642}', fill: '#369bdd', w: 240, h: 100}
];
const escapeXml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
	.replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fixture = '<mxfile host="app.diagrams.net">' + pages.map(p =>
	'<diagram id="' + p.id + '" name="' + p.name + '"><mxGraphModel grid="1" page="1" pageWidth="827" pageHeight="1169">' +
	'<root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
	'<mxCell id="shape" parent="1" vertex="1" value="' + escapeXml(p.label) +
	'" style="rounded=0;whiteSpace=wrap;html=0;fillColor=' + p.fill + ';strokeColor=none;">' +
	'<mxGeometry x="40" y="40" width="' + p.w + '" height="' + p.h + '" as="geometry"/>' +
	'</mxCell></root></mxGraphModel></diagram>').join('') + '</mxfile>';

function hash(bytes)
{
	return new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
}

// Hash the retained executable without reading its entire payload into memory.
function hashFile(file)
{
	const digest = new Bun.CryptoHasher('sha256');
	const fd = fs.openSync(file, 'r');
	const chunk = Buffer.alloc(1024 * 1024);
	try
	{
		let n;
		while ((n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0)
		{
			digest.update(chunk.subarray(0, n));
		}
		return digest.digest('hex');
	}
	finally
	{
		fs.closeSync(fd);
	}
}

function spawnWithLogs(row, cwd, timeout, save)
{
	try
	{
		// Create both logs before launch and stream directly to disk, even if
		// the process fails to start or is stopped by the timeout.
		const stdout = fs.openSync(row.stdout, 'wx');
		try
		{
			const stderr = fs.openSync(row.stderr, 'wx');
			try
			{
				const r = Bun.spawnSync(row.argv, {cwd, stdin: 'ignore',
					stdout, stderr, timeout, killSignal: 'SIGKILL'});
				row.exitCode = r.exitCode;
				row.signal = r.signalCode ?? null;
				row.timedOut = r.exitedDueToTimeout;
				row.processError = null;
				return r;
			}
			finally
			{
				fs.closeSync(stderr);
				row.stderrSHA256 = hashFile(row.stderr);
			}
		}
		finally
		{
			fs.closeSync(stdout);
			row.stdoutSHA256 = hashFile(row.stdout);
		}
	}
	catch (error)
	{
		row.processError = error.message;
		throw error;
	}
	finally
	{
		row.endedUTC = new Date().toISOString();
		save();
	}
}

function git(root, ...args)
{
	const r = Bun.spawnSync(['git', '-C', root, ...args], {stdout: 'pipe', stderr: 'pipe', timeout: 15000});
	assert.equal(r.exitedDueToTimeout, false, 'Git completed before timeout');
	assert.equal(r.exitCode, 0, r.stderr.toString('utf8'));
	return r.stdout.toString('utf8').trim();
}

function identity(root)
{
	const editor = path.join(root, 'drawio');
	assert.equal(fs.realpathSync(git(root, 'rev-parse', '--show-toplevel')), root);
	assert.equal(fs.realpathSync(git(editor, 'rev-parse', '--show-toplevel')), fs.realpathSync(editor));
	const desktop = git(root, 'rev-parse', 'HEAD');
	const editorPin = git(root, 'rev-parse', 'HEAD:drawio');
	const editorHead = git(editor, 'rev-parse', 'HEAD');
	assert.equal(editorHead, editorPin, 'actual editor checkout matches desktop gitlink');
	assert.equal(git(root, 'status', '--porcelain', '--untracked-files=no'), '', 'desktop tracked files clean');
	assert.equal(git(editor, 'status', '--porcelain', '--untracked-files=no'), '', 'editor tracked files clean');
	return {desktop, editor: editorHead,
		manifestSHA256: hash(fs.readFileSync(path.join(root, 'package.json'))),
		lockSHA256: hash(fs.readFileSync(path.join(root, 'package-lock.json')))};
}

// Only the XML emitted for this generated fixture is inspected. No viewer code
// is executed. Decode compressed diagram pages as well as plain XML pages.
function entities(s)
{
	return s.replace(/&(#x[0-9a-fA-F]+|#\d+|quot|apos|lt|gt|amp);/g, (_, name) =>
		name[0] === '#' ? String.fromCodePoint(name[1] === 'x' ?
			parseInt(name.slice(2), 16) : Number(name.slice(1))) :
			({quot: '"', apos: "'", lt: '<', gt: '>', amp: '&'})[name]);
}

function attrs(tag)
{
	return Object.fromEntries(Array.from(tag.matchAll(/([\w:-]+)="([^"]*)"/g), m => [m[1], entities(m[2])]));
}

function checkDiagram(xml, expected)
{
	assert.match(xml, /<mxfile\b/, 'embedded document');
	const actual = Array.from(xml.matchAll(/<diagram\b([^>]*)>([\s\S]*?)<\/diagram>/g));
	assert.deepEqual(actual.map(m => attrs(m[1]).id), expected.map(p => p.id), 'page identities/order');
	return actual.map((m, i) =>
	{
		const p = expected[i];
		assert.equal(attrs(m[1]).name, p.name);
		let body = m[2].trim();
		if (!body.startsWith('<'))
		{
			body = decodeURIComponent(inflateRawSync(Buffer.from(entities(body), 'base64')).toString('utf8'));
		}
		assert.match(body, /<mxGraphModel\b/);
		const cells = Array.from(body.matchAll(/<mxCell\b([^>]*)/g), match => attrs(match[1]));
		assert.deepEqual(cells.map(c => c.id), ['0', '1', 'shape']);
		assert.equal(cells[1].parent, '0');
		assert.equal(cells[2].parent, '1');
		assert.equal(cells[2].vertex, '1');
		assert.equal(cells[2].value, p.label, 'Unicode label');
		assert.ok(cells[2].style.split(';').includes('fillColor=' + p.fill));
		const geometry = body.match(/<mxGeometry\b([^>]*)/);
		assert.ok(geometry);
		const g = attrs(geometry[1]);
		assert.deepEqual([g.x, g.y, g.width, g.height], ['40', '40', String(p.w), String(p.h)]);
		return {id: p.id, name: p.name, label: cells[2].value, cells: cells.length, geometry: [g.x, g.y, g.width, g.height]};
	});
}

// Decode the ordinary noninterlaced 8-bit RGB/RGBA PNGs produced by Electron.
// Check independent container CRCs and pixel colors, not just the embedded XML.
function pngEvidence(bytes)
{
	assert.deepEqual(bytes.subarray(0, 8), Buffer.from([137,80,78,71,13,10,26,10]));
	let dimensions, xml, ended = false;
	const idat = [];
	for (let pos = 8; pos < bytes.length;)
	{
		assert.ok(pos + 12 <= bytes.length);
		const size = bytes.readUInt32BE(pos);
		const end = pos + 12 + size;
		assert.ok(end <= bytes.length);
		const type = bytes.toString('ascii', pos + 4, pos + 8);
		const data = bytes.subarray(pos + 8, end - 4);
		assert.equal(crc32(bytes.subarray(pos + 4, end - 4)), bytes.readUInt32BE(end - 4));
		if (type === 'IHDR')
		{
			assert.equal(dimensions, undefined);
			assert.equal(size, 13);
			assert.equal(data[8], 8);
			assert.ok(data[9] === 2 || data[9] === 6, 'RGB or RGBA');
			assert.deepEqual(Array.from(data.subarray(10)), [0, 0, 0]);
			dimensions = {width: data.readUInt32BE(0), height: data.readUInt32BE(4), channels: data[9] === 6 ? 4 : 3};
		}
		if (type === 'IDAT') idat.push(data);
		if (type === 'zTXt')
		{
			const nul = data.indexOf(0);
			if (nul >= 0 && data.toString('latin1', 0, nul) === 'mxGraphModel')
			{
				assert.equal(xml, undefined, 'one embedded diagram');
				assert.equal(data[nul + 1], 0);
				xml = decodeURIComponent(inflateSync(data.subarray(nul + 2)).toString('utf8'));
			}
		}
		pos = end;
		if (type === 'IEND')
		{
			assert.equal(size, 0);
			assert.equal(pos, bytes.length);
			ended = true;
			break;
		}
	}
	assert.ok(ended && dimensions && xml && idat.length);
	const {width, height, channels} = dimensions;
	assert.equal(width, pageWidth);
	assert.ok(height >= 150 && height <= 220, 'wide selected page, not tall Overview');
	const stride = width * channels;
	const raw = inflateSync(Buffer.concat(idat));
	assert.equal(raw.length, height * (stride + 1));
	let previous = Buffer.alloc(stride), blue = 0, red = 0;
	for (let y = 0; y < height; y++)
	{
		const pos = y * (stride + 1), filter = raw[pos];
		assert.ok(filter <= 4);
		const row = Buffer.alloc(stride);
		for (let x = 0; x < stride; x++)
		{
			const a = x < channels ? 0 : row[x - channels], b = previous[x];
			const c = x < channels ? 0 : previous[x - channels];
			const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
			const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			row[x] = (raw[pos + 1 + x] + [0, a, b, Math.floor((a + b) / 2), paeth][filter]) & 255;
		}
		for (let x = 0; x < stride; x += channels)
		{
			if (channels === 4 && row[x + 3] !== 255) continue;
			if (row[x] < 100 && row[x + 1] > 110 && row[x + 2] > 160) blue++;
			if (row[x] > 180 && row[x + 1] < 100 && row[x + 2] < 100) red++;
		}
		previous = row;
	}
	assert.ok(blue > width * height / 4, 'selected page blue artwork present');
	assert.ok(red < width * height / 100, 'no substantial Overview red artwork');
	return {width, height, bluePixels: blue, redPixels: red, pages: checkDiagram(xml, [pages[1]])};
}

// Read the dimensions and quantization tables from the generated JPEG header.
// This is not a JPEG pixel decoder; the PNG case supplies the artwork oracle.
function jpegEvidence(bytes)
{
	assert.equal(bytes.readUInt16BE(0), 0xffd8);
	assert.equal(bytes.readUInt16BE(bytes.length - 2), 0xffd9);
	let dimensions, scan = false;
	const quantization = [];
	for (let pos = 2; pos < bytes.length;)
	{
		assert.equal(bytes[pos++], 0xff);
		while (bytes[pos] === 0xff) pos++;
		const marker = bytes[pos++];
		const length = bytes.readUInt16BE(pos);
		assert.ok(length >= 2 && pos + length <= bytes.length);
		const data = bytes.subarray(pos + 2, pos + length);
		pos += length;
		if ([0xc0, 0xc1, 0xc2].includes(marker))
		{
			dimensions = {width: data.readUInt16BE(3), height: data.readUInt16BE(1)};
		}
		if (marker === 0xdb)
		{
			for (let i = 0; i < data.length;)
			{
				const info = data[i++];
				assert.equal(info >> 4, 0, '8-bit quantization');
				assert.ok(i + 64 <= data.length);
				quantization.push({id: info & 15, values: Array.from(data.subarray(i, i + 64))});
				i += 64;
			}
		}
		if (marker === 0xda)
		{
			assert.ok(pos < bytes.length - 2, 'nonempty scan');
			scan = true;
			break;
		}
	}
	assert.ok(scan && dimensions && quantization.length);
	assert.equal(dimensions.width, pageWidth);
	assert.ok(dimensions.height >= 150 && dimensions.height <= 220);
	return {...dimensions, quantization};
}

function htmlEvidence(bytes, selected)
{
	const html = bytes.toString('utf8');
	assert.match(html, /<!DOCTYPE html>/i);
	const match = html.match(/<div\b[^>]*\bdata-mxgraph="([^"]*)"[^>]*>/);
	assert.ok(match, 'viewer configuration');
	const viewerAttributes = attrs(match[0]);
	assert.ok((viewerAttributes.class || '').split(/\s+/).includes('mxgraph'), 'viewer container class');
	const scripts = Array.from(html.matchAll(/<script\b([^>]*)>/g), item => attrs(item[1]).src);
	assert.ok(scripts.includes('https://viewer.diagrams.net/js/viewer-static.min.js'), 'viewer script reference');
	const config = JSON.parse(entities(match[1]));
	assert.equal(config.xml, fixture, 'embedded document is byte-identical to generated input');
	assert.equal(config.nav, true);
	assert.equal(config.resize, true);
	assert.equal(config.highlight, selected ? '#123456' : '#0000ff');
	assert.equal(config.page, selected ? 1 : undefined);
	assert.equal(config.toolbar, selected ? 'layers' : 'pages zoom layers tags lightbox');
	assert.equal(config.lightbox, selected ? false : undefined);
	assert.equal(config['dark-mode'], selected ? 'dark' : undefined);
	assert.equal(config.target, selected ? '_self' : undefined);
	assert.equal((viewerAttributes.style || '').includes('max-width:100%'), !selected);
	return {pages: checkDiagram(config.xml, pages), page: config.page ?? null,
		toolbar: config.toolbar, lightbox: config.lightbox ?? null, theme: config['dark-mode'] ?? 'auto',
		target: config.target ?? 'auto', highlight: config.highlight, viewerClass: viewerAttributes.class, scripts};
}

function run()
{
	const argv = process.argv.slice(2);
	assert.equal(argv.length, 6, 'Pass --electron <exe> --app-root <checkout> --output-root <existing-dir>');
	const options = Object.fromEntries([0, 2, 4].map(i => [argv[i], argv[i + 1]]));
	assert.deepEqual(Object.keys(options).sort(), ['--app-root', '--electron', '--output-root']);
	const electron = fs.realpathSync(options['--electron']);
	const root = fs.realpathSync(options['--app-root']);
	assert.ok(fs.statSync(electron).isFile());
	const outputRoot = fs.realpathSync(options['--output-root']);
	const out = fs.mkdtempSync(path.join(outputRoot, 'drawio-export-'));
	const receiptPath = path.join(out, 'receipt.json');
	const receipt = {scope: 'ordinary standalone export; no product qualification', platform: process.platform,
		runnerRuntime: 'Bun', bun: Bun.version, runnerExecutable: process.execPath,
		runnerExecutableSHA256: hashFile(process.execPath), electron, electronSHA256: hashFile(electron), runnerSHA256: hashFile(__filename),
		appRoot: root, outputRoot: out, timeoutMs, cases: [], passed: false,
		limitations: ['Standalone application only; not a signed candidate or KELD qualification.',
			'JPEG evidence is dimensions and quantization, not decoded artwork.',
			'HTML evidence is generated content, not external viewer execution.',
			'Timeout bounds the direct child; descendant cleanup is not independently verified.']};
	const save = () => fs.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n');
	console.log(receiptPath);
	save();
	try
	{
		receipt.source = identity(root);
		const input = path.join(out, 'fixture.drawio');
		fs.writeFileSync(input, fixture, {flag: 'wx'});
		receipt.inputSHA256 = hash(fs.readFileSync(input));
		receipt.inputPages = pages;
		save();
		function exportCase(name, extension, flags, verify, invalid = false)
		{
			const profile = path.join(out, name + '-profile');
			fs.mkdirSync(profile);
			const output = path.join(out, name + '.' + extension);
			const stdout = path.join(out, name + '.stdout'), stderr = path.join(out, name + '.stderr');
			const args = [root, '--user-data-dir=' + profile, '--export', '--timeout', '30',
				'--format', extension, ...flags, '--output', output, input];
			const row = {name, argv: [electron, ...args], profile, output, stdout, stderr, startedUTC: new Date().toISOString(), passed: false};
			receipt.cases.push(row);
			save();
			const r = spawnWithLogs(row, root, timeoutMs, save);
			row.outputExists = fs.existsSync(output);
			const bytes = row.outputExists ? fs.readFileSync(output) : null;
			if (bytes !== null)
			{
				row.outputBytes = bytes.length;
				row.outputSHA256 = hash(bytes);
			}
			try
			{
				assert.equal(r.exitedDueToTimeout, false, 'subprocess completed before timeout');
				assert.equal(row.signal, null);
				assert.equal(r.exitCode, invalid ? 1 : 0);
				if (invalid)
				{
					assert.equal(row.outputExists, false);
					assert.match(fs.readFileSync(stderr, 'utf8'), /Invalid page index:/);
				}
				else
				{
					assert.ok(row.outputExists);
					assert.ok(bytes.length > 0);
					row.evidence = verify(bytes);
				}
				row.passed = true;
			}
			catch (e)
			{
				row.failure = e.message;
				throw e;
			}
			finally
			{
				save();
			}
			return row;
		}
		const selected = ['--page-index', '2', '--width', String(pageWidth), '--theme', 'light'];
		const png = exportCase('selected-png', 'png', [...selected, '--embed-diagram'], pngEvidence);
		const zero = exportCase('jpeg-zero', 'jpeg', [...selected, '--quality', '0'], jpegEvidence);
		const ninety = exportCase('jpeg-ninety', 'jpeg', [...selected, '--quality', '90'], jpegEvidence);
		for (const row of [zero, ninety])
		{
			assert.deepEqual([row.evidence.width, row.evidence.height], [png.evidence.width, png.evidence.height]);
		}
		assert.notEqual(zero.outputSHA256, ninety.outputSHA256);
		const sum = row => row.evidence.quantization.flatMap(table => table.values).reduce((a, b) => a + b, 0);
		assert.ok(sum(zero) > sum(ninety), 'quality zero has coarser quantization than quality 90');
		receipt.jpegComparison = {sameDimensions: true, distinctBytes: true, zeroQuantizationSum: sum(zero), ninetyQuantizationSum: sum(ninety)};
		exportCase('html-all-pages', 'html', ['--all-pages'], bytes => htmlEvidence(bytes, false));
		exportCase('html-selected', 'html', ['--page-index', '2', '--html-theme', 'dark', '--html-zoom', 'false',
			'--html-lightbox', 'false', '--html-tags', 'false', '--html-fit', 'false', '--html-link-target', 'self',
			'--html-link-color', '#123456'], bytes => htmlEvidence(bytes, true));
		exportCase('invalid-fractional-page', 'png', ['--page-index', '2.5', '--width', String(pageWidth)], null, true);
		assert.equal(hash(fs.readFileSync(input)), receipt.inputSHA256, 'fixture unchanged');
		receipt.sourceAfter = identity(root);
		assert.deepEqual(receipt.sourceAfter, receipt.source, 'source identities unchanged');
		assert.equal(hashFile(electron), receipt.electronSHA256, 'Electron executable unchanged');
		assert.equal(hashFile(__filename), receipt.runnerSHA256, 'runner unchanged');
		assert.equal(hashFile(process.execPath), receipt.runnerExecutableSHA256, 'Bun executable unchanged');
		assert.equal(receipt.cases.length, 6);
		assert.ok(receipt.cases.every(row => row.passed));
		receipt.passed = true;
	}
	catch (e)
	{
		receipt.failure = e.stack || String(e);
		process.exitCode = 1;
	}
	finally
	{
		save();
	}
}

if (require.main === module) run();
module.exports = {spawnWithLogs};

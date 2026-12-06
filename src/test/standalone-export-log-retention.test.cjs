const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {spawnWithLogs} = require('./standalone-export-smoke.cjs');

function fixture(command, timeout, verify)
{
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawio-log-test-'));
	try
	{
		const row = {argv: command(dir), stdout: path.join(dir, 'stdout'),
			stderr: path.join(dir, 'stderr'), passed: false};
		const receiptPath = path.join(dir, 'receipt.json');
		const save = () => fs.writeFileSync(receiptPath, JSON.stringify(row));
		save();
		let error;
		try { spawnWithLogs(row, dir, timeout, save); }
		catch (e) { error = e; }
		const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
		assert.ok(receipt.endedUTC);
		assert.equal(receipt.passed, false);
		const stdout = fs.readFileSync(row.stdout), stderr = fs.readFileSync(row.stderr);
		const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
		assert.equal(receipt.stdoutSHA256, sha256(stdout));
		assert.equal(receipt.stderrSHA256, sha256(stderr));
		verify(receipt, stdout.toString(), stderr.toString(), error);
	}
	finally
	{
		fs.rmSync(dir, {recursive: true});
	}
}

const output = 'console.log("fixture stdout"); console.error("fixture stderr");';
for (const exitCode of [0, 1])
{
	test('retains logs and receipt for exit ' + exitCode, () =>
	{
		fixture(() => [process.execPath, '-e', output + 'process.exit(' + exitCode + ')'], 5000,
			(row, stdout, stderr, error) =>
			{
				assert.equal(error, undefined);
				assert.equal(row.exitCode, exitCode);
				assert.equal(row.timedOut, false);
				assert.equal(row.signal, null);
				assert.equal(row.processError, null);
				assert.equal(stdout, 'fixture stdout\n');
				assert.equal(stderr, 'fixture stderr\n');
			});
	});
}

test('retains output written before a timeout', () =>
{
	fixture(() => [process.execPath, '-e', output + 'setTimeout(() => {}, 10000)'], 1500,
		(row, stdout, stderr, error) =>
		{
			assert.equal(error, undefined);
			assert.equal(row.timedOut, true);
			assert.equal(row.processError, null);
			assert.equal(stdout, 'fixture stdout\n');
			assert.equal(stderr, 'fixture stderr\n');
		});
});

test('retains empty logs and receipt when spawn throws', () =>
{
	fixture(dir => [path.join(dir, 'missing-executable')], 5000,
		(row, stdout, stderr, error) =>
		{
			assert.ok(error);
			assert.equal(row.processError, error.message);
			assert.equal(stdout, '');
			assert.equal(stderr, '');
		});
});

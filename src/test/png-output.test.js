import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { writePngWithText } from '../main/png-output.js';

const signature = Buffer.from('89504e470d0a1a0a', 'hex');

function chunk(name, data)
{
	const type = Buffer.from(name, 'ascii');
	const result = Buffer.alloc(data.length + 12);
	result.writeUInt32BE(data.length, 0);
	type.copy(result, 4);
	data.copy(result, 8);
	result.writeUInt32BE(crc32(Buffer.concat([type, data])), 8 + data.length);
	return result;
}

function image(dpi)
{
	const header = Buffer.alloc(13);
	header.writeUInt32BE(2, 0);
	header.writeUInt32BE(2, 4);
	header[8] = 8;
	header[9] = 6;
	const scanlines = Buffer.from([
		0, 255, 0, 0, 255, 0, 255, 0, 255,
		0, 0, 0, 255, 255, 255, 255, 255, 255
	]);
	const parts = [signature, chunk('IHDR', header)];
	if (dpi != null)
	{
		const physical = Buffer.alloc(9);
		const density = Math.round(dpi / 0.0254);
		physical.writeUInt32BE(density, 0);
		physical.writeUInt32BE(density, 4);
		physical[8] = 1;
		parts.push(chunk('pHYs', physical));
	}
	parts.push(chunk('tEXt', Buffer.concat([Buffer.from('Title', 'latin1'),
		Buffer.from([0]), Buffer.from('Test diagram', 'latin1')])));
	const data = deflateSync(scanlines);
	const middle = Math.floor(data.length / 2);
	parts.push(chunk('IDAT', data.subarray(0, middle)),
		chunk('IDAT', data.subarray(middle)), chunk('IEND', Buffer.alloc(0)));
	return Buffer.concat(parts);
}

function chunks(bytes)
{
	assert.deepEqual(bytes.subarray(0, 8), signature);
	const result = [];
	let offset = 8;
	while (offset < bytes.length)
	{
		const length = bytes.readUInt32BE(offset);
		const type = bytes.subarray(offset + 4, offset + 8);
		const data = bytes.subarray(offset + 8, offset + 8 + length);
		assert.equal(bytes.readUInt32BE(offset + 8 + length),
			crc32(Buffer.concat([type, data])));
		result.push({name: type.toString('ascii'), data});
		offset += length + 12;
	}
	assert.equal(offset, bytes.length);
	assert.equal(result[0].name, 'IHDR');
	assert.equal(result.at(-1).name, 'IEND');
	return result;
}

function physical(bytes, dpi)
{
	const parts = chunks(bytes);
	const matches = parts.filter(part => part.name === 'pHYs');
	assert.equal(matches.length, 1);
	assert.equal(matches[0].data.length, 9);
	const density = Math.round(dpi / 0.0254);
	assert.equal(matches[0].data.readUInt32BE(0), density);
	assert.equal(matches[0].data.readUInt32BE(4), density);
	assert.equal(matches[0].data[8], 1);
	assert.ok(parts.indexOf(matches[0]) < parts.findIndex(part => part.name === 'IDAT'));
}

function otherChunks(bytes)
{
	return chunks(bytes).filter(part => part.name !== 'pHYs');
}

test('adds requested physical dimensions to generated PNG without DPI', () =>
{
	const input = image();
	const output = writePngWithText(input, 'dpi', 300);
	physical(output, 300);
	assert.deepEqual(otherChunks(output), otherChunks(input));
});

test('replaces existing physical dimensions without duplicating the chunk', () =>
{
	const input = image(96);
	const output = writePngWithText(input, 'dpi', 300);
	physical(output, 300);
	assert.equal(output.length, input.length);
	assert.deepEqual(otherChunks(output), otherChunks(input));
});

test('repeated DPI changes retain one physical dimensions chunk', () =>
{
	const input = image(96);
	const first = writePngWithText(input, 'dpi', 300);
	const output = writePngWithText(first, 'dpi', 150);
	physical(output, 150);
	assert.deepEqual(otherChunks(output), otherChunks(input));
});

test('embedded diagram and requested DPI preserve original pixels and metadata', () =>
{
	const input = image(96);
	const xml = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" value="Caf\u00e9 \u03a9"/></root></mxGraphModel>';
	const withDpi = writePngWithText(input, 'dpi', 300);
	const output = writePngWithText(withDpi, 'mxGraphModel', xml, true);
	physical(output, 300);
	const parts = chunks(output);
	const embedded = parts.filter(part => part.name === 'zTXt');
	assert.equal(embedded.length, 1);
	const data = embedded[0].data;
	const keywordEnd = data.indexOf(0);
	assert.equal(data.subarray(0, keywordEnd).toString('latin1'), 'mxGraphModel');
	assert.equal(data[keywordEnd + 1], 0);
	assert.equal(decodeURIComponent(inflateSync(data.subarray(keywordEnd + 2)).toString()), xml);
	assert.deepEqual(parts.filter(part => !['pHYs', 'zTXt'].includes(part.name)), otherChunks(input));
	const pixelData = bytes => inflateSync(Buffer.concat(chunks(bytes)
		.filter(part => part.name === 'IDAT').map(part => part.data)));
	assert.deepEqual(pixelData(output), pixelData(input));
});

test('base64 output matches binary diagram embedding', () =>
{
	const input = image();
	const xml = '<mxGraphModel><root><mxCell id="0"/></root></mxGraphModel>';
	const binary = writePngWithText(input, 'mxGraphModel', xml, true, false);
	const base64 = writePngWithText(input, 'mxGraphModel', xml, true, true);
	assert.deepEqual(Buffer.from(base64, 'base64'), binary);
});

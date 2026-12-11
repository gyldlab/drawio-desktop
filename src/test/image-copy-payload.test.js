import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Buffer} from 'node:buffer';
import {imageCopyPayload} from '../main/image-copy-payload.js';

// Tiny actual PNG, from the retained portable ordinary image regression.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAAHklEQVR4nGP4z8Dwn+E/QwOIYmL4z8DAwPD/AEgQAHSMCTsIjROVAAAAAElFTkSuQmCC', 'base64');
const original = 'data:image/png;base64,' + png.toString('base64');

test('keeps native PNG bytes and exact original image URL in the two MIME values', async () =>
{
	const payload = imageCopyPayload({dataUrl: original, w: 3, h: 2}, png);
	assert.deepEqual(Object.keys(payload), ['image/png', 'text/html']);
	assert.equal(payload['image/png'].type, 'image/png');
	assert.deepEqual(Buffer.from(await payload['image/png'].arrayBuffer()), png);
	assert.equal(payload['text/html'], '<img src="' + original + '" width="3" height="2">');
});

test('omits both dimensions for the image-dialog copy operation', () =>
{
	const payload = imageCopyPayload({dataUrl: original, w: null, h: null}, png);
	assert.equal(payload['text/html'], '<img src="' + original + '">');
});

test('omits dimensions when one dimension is absent', () =>
{
	for (const d of [{w: 3}, {h: 2}, {w: null, h: 2}, {w: 3, h: null}])
	{
		assert.equal(imageCopyPayload({dataUrl: original, ...d}, png)['text/html'],
			'<img src="' + original + '">');
	}
});

test('preserves the existing explicit-dimension HTML shape', () =>
{
	assert.equal(imageCopyPayload({dataUrl: original, w: 420, h: 176}, png)['text/html'],
		'<img src="' + original + '" width="420" height="176">');
});

test('keeps the original format and bytes in HTML independently of the PNG representation', async () =>
{
	// Actual tiny JPEG from the retained image-conversion regression.
	const jpg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgr/2wBDAQICAgICAgUDAwUKBwYHCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgr/wAARCAAFAAcDAREAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDg6/bD8jP/2Q==', 'base64');
	const url = 'data:image/jpeg;base64,' + jpg.toString('base64');
	const payload = imageCopyPayload({dataUrl: url, w: null, h: null}, png);
	assert.equal(payload['text/html'], '<img src="' + url + '">');
	assert.deepEqual(Buffer.from(await payload['image/png'].arrayBuffer()), png);
});

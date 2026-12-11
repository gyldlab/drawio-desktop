/**
 * Prepare the two representations used by Electron's image-copy operation.
 * The caller supplies PNG bytes from the existing native image converter.
 * Retain the original data URL in HTML: re-encoding PNG can discard diagram
 * metadata embedded in the original image.
 */
export function imageCopyPayload(data, pngBytes)
{
	const html = (data.w == null || data.h == null)
		? '<img src="' + data.dataUrl + '">'
		: '<img src="' + data.dataUrl + '" width="' + data.w +
			'" height="' + data.h + '">';

	return {
		'image/png': new Blob([pngBytes], {type: 'image/png'}),
		'text/html': html
	};
}

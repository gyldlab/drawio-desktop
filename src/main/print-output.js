import { runWindowExport } from './window-export.js';

// Printing uses callbacks rather than promises. Accept only the first
// completion of each attempt and retire the wait if its window closes.
export function renderPrintOutput(browser, contents, options, onSuccess, onError, onPrinterError)
{
	const print = settings => new Promise(resolve =>
	{
		contents.print(settings, (success, errorType) => resolve({success, errorType}));
	});

	return runWindowExport(browser, async ({step}) =>
	{
		const result = await step(() => print(options));

		// Retain the existing one-time fallback for older printer settings.
		if (!result.success && result.errorType == 'Invalid printer settings')
		{
			return step(() =>
			{
				console.log('Print settings rejected by Electron, retrying without settings');
				return print({});
			});
		}

		return result;
	}, async ({success, errorType}) =>
	{
		// Preserve the existing print-dialog completion convention, even
		// when the user cancels or the printer reports an ordinary failure.
		await onSuccess({});

		if (!success && errorType != 'Print job canceled')
		{
			await onPrinterError(errorType);
		}
	}, onError);
}

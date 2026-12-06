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
	}, ({success, errorType}) =>
	{
		// A native printer callback retains the existing empty completion.
		const reported = onSuccess({});

		if (success || errorType == 'Print job canceled') return reported;

		// The actual reply is synchronous. Keep the notification in that
		// same turn even if replying closes the transient print window.
		// If a consumer instead returns a promise, do not open a new
		// dialog after that asynchronous report has outlived its window.
		if (reported != null && typeof reported.then == 'function')
		{
			return Promise.resolve(reported).then(() =>
			{
				if (!browser.isDestroyed()) return onPrinterError(errorType);
			});
		}

		return onPrinterError(errorType);
	}, onError);
}

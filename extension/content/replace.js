// Injected first when the extension was updated or reloaded while the page was open. Asks the
// scripts of the previous version, which can no longer reach the extension, to clean up.
document.dispatchEvent(new Event('tidy-translate:replaced'));

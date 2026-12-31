// The notice about a newer version, in the popup and on the options page.
import { ask } from './ui.js';

export const connectCommand = (version) => `npx --yes github:juzser/tidy-translate-chrome-extension#v${version}`;

const element = (tag, properties = {}, ...children) => {
  const created = Object.assign(document.createElement(tag), properties);
  created.append(...children);
  return created;
};

/** `isOpen`: whether the steps are shown at once. */
export function showUpdateNotice(box, { update, providers }, t, { isOpen, onDismiss }) {
  if (box.dataset.version === (update?.version ?? '') && box.childElementCount > 0 === Boolean(update)) return; // keeps the steps open while the popup refreshes
  box.dataset.version = update?.version ?? '';
  box.hidden = !update;
  if (!update) return box.replaceChildren();
  const link = (name, href) => element('a', { href, target: '_blank', rel: 'noreferrer', textContent: t(name) });
  const steps = [
    element('li', {}, link('updateDownload', update.zip)),
    element('li', { textContent: t('updateReplace') }),
    element('li', { textContent: t('updateReload') }),
  ];
  if (providers.some(({ hostState }) => ['OK', 'HOST_OUTDATED'].includes(hostState))) steps.push(element('li', {}, t('updateCli'), element('code', { textContent: connectCommand(update.version) })));
  box.replaceChildren(
    element('strong', { textContent: t('updateAvailable', update.version) }),
    element('div', { className: 'update-links' },
      link('updateNews', update.url),
      element('button', {
        type: 'button', className: 'plain', textContent: t('updateDismiss'),
        onclick: async () => {
          await ask({ type: 'update-dismiss', version: update.version });
          await onDismiss();
        },
      })),
    element('details', { open: isOpen }, element('summary', { textContent: t('updateHow') }), element('ol', {}, ...steps), element('p', { textContent: t('updateKeeps') })),
  );
}

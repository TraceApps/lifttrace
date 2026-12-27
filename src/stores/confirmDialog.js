import { writable } from 'svelte/store';
import { say } from '../lib/say.js';

/** Global confirm-dialog store.
 *
 *  Usage from any component:
 *    import { confirmDialog } from '../../stores/confirmDialog.js';
 *    if (!await confirmDialog({ title: 'Delete?', message: '...', dangerous: true })) return;
 *
 *  A single <ConfirmDialogMount /> instance (mounted in App.svelte) renders
 *  the Dialog and resolves the awaiting promise on user action.
 */

export const confirmRequest = writable(null);

export function confirmDialog({
  title = say('common.are_you_sure', 'Are you sure?'),
  message = '',
  confirmText = 'OK',
  cancelText = undefined, // Dialog's own, in the app's language
  dangerous = false,
} = {}) {
  return new Promise(resolve => {
    confirmRequest.set({ title, message, confirmText, cancelText, dangerous, resolve });
  });
}

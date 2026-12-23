import type { TrialAccountView } from '@factoryze/protocol';

/**
 * What the trial dialog shows for a signed-in account. Credit is attached to the account's email,
 * so the only thing a person can ever be asked to do here is to request credit.
 */
export type TrialCreditState = {
  kind: 'ready' | 'none' | 'waiting' | 'declined' | 'low' | 'spent' | 'expired' | 'daily' | 'blocked' | 'paused';
  /** Short status for the account card. */
  label: string;
  /** One or two sentences saying where things stand and what happens next. */
  message: string;
  /** True when "Use trial credits" may be pressed. */
  canUse: boolean;
  /** Label of the request button, when asking for credit is the next step. */
  request?: 'Request credit' | 'Request more credit';
};

export function trialCreditState(view: TrialAccountView): TrialCreditState {
  const a = view.account;
  const serviceOn = view.inferenceEnabled && view.programEnabled;
  if (!a) return { kind: 'none', label: 'Not signed in', message: 'Sign in with your email to see your credit.', canUse: false };
  if (a.suspended) return { kind: 'blocked', label: 'Account blocked', message: 'The project owner has blocked this account. Contact them, or use your own API key.', canUse: false };
  const expired = a.claimed && Date.parse(a.expiresAt) <= Date.now();
  const usable = a.claimed && !expired && a.availableMicro > 0 && !view.creditTooLow;
  if (!usable) {
    if (view.creditRequested) return { kind: 'waiting', label: 'Waiting for approval', message: 'Request sent. You can close this window; your credit will be here once the project owner approves it. Until then you can work on tasks without the agent, or use your own API key.', canUse: false };
    if (view.creditDeclined) return { kind: 'declined', label: 'Request declined', message: `The project owner declined your request${view.creditDeclineMessage ? `: “${view.creditDeclineMessage}”` : '.'} You can ask again, or use your own API key.`, canUse: false, request: a.claimed ? 'Request more credit' : 'Request credit' };
    if (!a.claimed) return { kind: 'none', label: 'No credit yet', message: 'Credit is attached to your email, and none is waiting for this address. Ask the project owner for some.', canUse: false, request: 'Request credit' };
    if (!expired && a.availableMicro > 0) return { kind: 'low', label: 'Not enough credit', message: 'What you have left is less than one model call can cost. You can ask for more, or use your own API key.', canUse: false, request: 'Request more credit' };
    return expired
      ? { kind: 'expired', label: 'Credit expired', message: 'Your trial credit has expired. You can ask for more, or use your own API key.', canUse: false, request: 'Request more credit' }
      : { kind: 'spent', label: 'Credit used up', message: 'You have used all of your trial credit. You can ask for more, or use your own API key.', canUse: false, request: 'Request more credit' };
  }
  if (!serviceOn) return { kind: 'paused', label: 'Trial credits are paused', message: 'Trial credits are paused right now. Your credit and your work are saved; try again later or use your own API key.', canUse: false };
  if (a.dailyLimitMicro && a.dailyAvailableMicro === 0) {
    return { kind: 'daily', label: 'Daily limit reached', message: `You have reached today's limit. It resets at ${a.dailyResetAt ? new Date(a.dailyResetAt).toLocaleString() : '00:00 UTC'}.`, canUse: false };
  }
  return { kind: 'ready', label: 'Credit ready', message: 'Your credit is ready. Choose a model and start.', canUse: view.models.length > 0 };
}

export type TrialFooterButton = { action: 'close' | 'request' | 'check' | 'use'; label: string; primary: boolean };

/**
 * The dialog footer for a signed-in account, left to right. The main button is the one next step and comes last.
 * A button that cannot be pressed is never shown, and "Cancel" appears only beside a choice that can be abandoned.
 */
export function trialFooter(state: TrialCreditState): TrialFooterButton[] {
  if (state.canUse) return [{ action: 'close', label: 'Cancel', primary: false }, { action: 'use', label: 'Use trial credits', primary: true }];
  if (state.request) return [{ action: 'close', label: 'Close', primary: false }, { action: 'request', label: state.request, primary: true }];
  if (state.kind === 'waiting') return [{ action: 'check', label: 'Check again', primary: false }, { action: 'close', label: 'Close', primary: true }];
  return [{ action: 'close', label: 'Close', primary: true }];
}

// This file is a classic script on purpose: it emits no module syntax, so it
// runs from a file:// page without Chromium's module loading restrictions.
// Types are shared through import type expressions instead of imports.

type JourneyApi = import('../preload.js').JourneyApi;
type PendingConfirmation = import('../confirm.js').PendingConfirmation;
type SessionStatus = import('../session.js').SessionStatus;

interface JourneyWindow extends Window {
  journey: JourneyApi;
}

// The preload bridge exposes `window.journey`; a top-level lexical binding with
// the same name collides with that global and stops this script from running.
const journeyApi = (window as Window as JourneyWindow).journey;

const surface = new URLSearchParams(window.location.search).get('surface') ?? 'overlay';
document.body.dataset.surface = surface;

/** How much of an action payload a card shows before it is cut off. */
const MAX_ACTION_LENGTH = 1200;

function required<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (element === null) {
    throw new Error(`Renderer is missing the required element: ${selector}`);
  }
  return element;
}

const statusElement = required<HTMLElement>('#status');
const confirmationsElement = required<HTMLElement>('#confirmations');
const stopElement = required<HTMLButtonElement>('#stop');
const startForm = required<HTMLFormElement>('#start-form');
const instructionElement = required<HTMLInputElement>('#instruction');
const recordElement = document.querySelector<HTMLInputElement>('#record');
const recordToggle = document.querySelector<HTMLElement>('#record-toggle');
const studioElement = document.querySelector<HTMLButtonElement>('#studio');

// Recording and Studio belong to the control window; the overlay stays minimal.
if (surface === 'overlay') {
  if (recordToggle !== null) recordToggle.style.display = 'none';
  if (studioElement !== null) studioElement.style.display = 'none';
}

function summarizeAction(action: unknown): string {
  if (typeof action === 'string') {
    return action;
  }

  if (action !== null && typeof action === 'object') {
    const record = action as Record<string, unknown>;
    for (const key of ['type', 'kind', 'name', 'action', 'description']) {
      const value = record[key];
      if (typeof value === 'string' && value.length > 0) {
        return value;
      }
    }

    try {
      return JSON.stringify(action) ?? String(action);
    } catch {
      return String(action);
    }
  }

  return String(action);
}

/** The action as bounded, readable JSON; never the whole unbounded payload. */
function actionJson(action: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(action, null, 2) ?? String(action);
  } catch {
    text = String(action);
  }

  return text.length > MAX_ACTION_LENGTH ? `${text.slice(0, MAX_ACTION_LENGTH)}…` : text;
}

function createButton(label: string, className: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.addEventListener('click', onClick);
  return button;
}

function renderConfirmation(confirmation: PendingConfirmation): HTMLElement {
  const card = document.createElement('article');
  card.className = 'card';
  card.dataset.confirmationId = confirmation.id;

  const action = document.createElement('p');
  action.className = 'card__action';
  action.textContent = summarizeAction(confirmation.action);

  const reasons = document.createElement('ul');
  reasons.className = 'card__reasons';
  for (const reason of confirmation.reasons) {
    const item = document.createElement('li');
    item.textContent = reason;
    reasons.append(item);
  }

  const payload = document.createElement('pre');
  payload.className = 'card__payload';
  payload.textContent = actionJson(confirmation.action);

  const actions = document.createElement('div');
  actions.className = 'card__actions';
  actions.append(
    createButton('Deny', 'button button--deny', () => {
      journeyApi.respond(confirmation.id, false);
    }),
    createButton('Allow', 'button button--allow', () => {
      journeyApi.respond(confirmation.id, true);
    }),
  );

  card.append(action, reasons, payload, actions);
  return card;
}

function renderPending(pending: PendingConfirmation[]): void {
  confirmationsElement.replaceChildren(...pending.map(renderConfirmation));
  // Keyboard users must be able to answer without reaching for the mouse.
  if (surface === 'overlay' && pending.length > 0) {
    confirmationsElement.querySelector<HTMLButtonElement>('.button--allow')?.focus();
  }
}

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || surface !== 'overlay') {
    return;
  }
  const id = confirmationsElement
    .querySelector<HTMLElement>('[data-confirmation-id]')
    ?.getAttribute('data-confirmation-id');
  if (id !== null && id !== undefined) {
    journeyApi.respond(id, false);
  }
});

function showStatus(status: SessionStatus): void {
  statusElement.textContent = status.caption;
  statusElement.dataset.state = status.state;
}

journeyApi.onStatus(showStatus);

journeyApi.onConfirm(renderPending);

stopElement.addEventListener('click', () => {
  journeyApi.stop();
});

studioElement?.addEventListener('click', () => {
  journeyApi.openStudio();
});

startForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const instruction = instructionElement.value.trim();
  if (instruction.length === 0) {
    return;
  }

  instructionElement.value = '';
  void journeyApi
    .start(instruction, { record: recordElement?.checked === true })
    .then((result) => {
      if (!result.ok) {
        showStatus({ state: 'stopped', caption: result.error });
      }
    })
    .catch((error: unknown) => {
      showStatus({
        state: 'stopped',
        caption: error instanceof Error ? error.message : String(error),
      });
    });
});

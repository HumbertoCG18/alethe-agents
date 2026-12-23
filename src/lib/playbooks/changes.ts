type Listener = () => void | Promise<void>

const listeners = new Set<Listener>()

/** Marks that the playbook set selector was used on this PC. */
export const PLAYBOOK_SET_CHOSEN_KEY = 'playbooks.setChosen'

export function onPlaybooksChanged(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Settles when every listener has; rejects for a caller that waits, never for one that does not. */
export function notifyPlaybooksChanged(): Promise<void> {
  const done = Promise.all([...listeners].map((listener) => listener())).then(() => undefined)
  done.catch(() => undefined)
  return done
}

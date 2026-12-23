import type { ReactNode } from 'react'

import { useT } from '../../../../lib/i18n'
import type { MessageKey } from '../../../../lib/i18n/messages/en'
import { PLAYBOOK_SET_CHOSEN_KEY } from '../../../../lib/playbooks/changes'
import { readScopedStorage } from '../../../../lib/storageNamespace'
import type { PlaybookSet } from '../../../../lib/types'
import { useUiStore } from '../../../../stores/uiStore'
import { Dropdown } from '../../../ui/Dropdown'
import styles from './PlaybookSetBar.module.css'

const SET_NAME: Record<PlaybookSet, MessageKey> = {
  alethe: 'playbooks.set.alethe',
  lab: 'playbooks.set.lab',
  custom: 'playbooks.set.custom',
}

type Props = {
  set: PlaybookSet
  hasCopy: boolean
  disabled: boolean
  onSelect: (set: PlaybookSet) => void
  /** What the selector sits above. */
  children: ReactNode
}

export function PlaybookSetBar({ set, hasCopy, disabled, onSelect, children }: Props) {
  const t = useT()
  const sets: PlaybookSet[] = hasCopy ? ['alethe', 'lab', 'custom'] : ['alethe', 'lab']
  const hint: MessageKey =
    set === 'alethe'
      ? hasCopy
        ? 'playbooks.setHint.aletheWithCopy'
        : 'playbooks.setHint.alethe'
      : `playbooks.setHint.${set}`

  return (
    <div className={styles.layout}>
      <div className={styles.bar}>
        <Dropdown
          rootClassName={styles.select}
          ariaLabel={t('playbooks.setLabel')}
          value={set}
          options={sets.map((value) => ({ value, label: t(SET_NAME[value]) }))}
          disabled={disabled}
          onChange={(value) => {
            const next = sets.find((item) => item === value)
            if (next && next !== set) onSelect(next)
          }}
        />
        <p className={styles.hint}>{t(hint)}</p>
      </div>
      <div className={styles.body}>{children}</div>
    </div>
  )
}

function selectorUsed(): boolean {
  try {
    return readScopedStorage(PLAYBOOK_SET_CHOSEN_KEY) !== null
  } catch {
    return false // Storage can be blocked
  }
}

/** Above the roles and rules: which set they belong to. */
export function PlaybookSetLine() {
  const t = useT()
  const set = useUiStore((state) => state.playbookSet)
  if (set === null) return null
  if (set === 'unreadable') return <p className={styles.line}>{t('playbooks.setUnreadable')}</p>
  // Someone on the original who never used the selector sees the screen as it was.
  if (set === 'alethe' && !selectorUsed()) return null
  return <p className={styles.line}>{t('playbooks.setLine', { set: t(SET_NAME[set]) })}</p>
}

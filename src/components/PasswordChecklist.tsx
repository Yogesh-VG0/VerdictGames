import React from 'react';
import { Check, Circle } from 'lucide-react';
import { passwordChecks, passwordFeedback } from '@/lib/auth/password';

export default function PasswordChecklist({ password, id }: {
  password: string; id: string;
}) {
  const rules = passwordChecks(password);
  return (
    <div id={id} className="space-y-2 px-1 pt-2 text-xs leading-5 text-secondary">
      <ul aria-label="Password requirements" className="grid grid-cols-1 gap-x-2 min-[360px]:grid-cols-2">
        {rules.map(({label, met}, i) => (
          <li key={label} className={i === 0 ? 'col-span-full' : undefined}>
            <span className="flex items-center gap-1.5">
              {met ? <Check aria-hidden="true" className="size-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
                : <Circle aria-hidden="true" className="size-3.5 shrink-0" />}
              <span className="sr-only">{met ? 'Met' : 'Missing'} </span>{label}
            </span>
          </li>
        ))}
      </ul>
      <p role="status" aria-live="polite">{passwordFeedback(password)}</p>
    </div>
  );
}

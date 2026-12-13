import { useState } from 'react';
import { ClipboardCopy, ArrowRight } from 'lucide-react';
import { ActionButton, MultilineField } from './Controls';

export function InterviewExchange({
  name,
  prompt,
  send,
  back,
  busy,
}: {
  name: string;
  prompt: string;
  send: (reply: string) => void;
  back: () => void;
  busy: boolean;
}) {
  const [reply, setReply] = useState('');
  const [status, setStatus] = useState('');
  return (
    <section className="boss-scroll">
      <div className="boss-panel">
        <h1>Ask {name} to lead</h1>
        <p>
          Copy the brief into {name}. Paste the three questions it returns here to continue the interview.
        </p>
        <details>
          <summary>Review the prompt before sharing</summary>
          <pre>{prompt}</pre>
        </details>
        <ActionButton
          className="synod-button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(prompt);
              setStatus('Copied');
            } catch {
              setStatus('Select and copy the prompt above.');
            }
          }}
        >
          <ClipboardCopy size={16} />
          Copy prompt
        </ActionButton>
        <p role="status">{status}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && reply.trim()) send(reply.trim());
          }}
        >
          <label>
            Reply from {name}
            <MultilineField
              autoFocus
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              rows={5}
              maxLength={16000}
              placeholder='["First question?", "Second question?", "Third question?"]'
            />
          </label>
          <div className="boss-actions">
            <ActionButton type="button" disabled={busy} onClick={back}>
              Back to task
            </ActionButton>
            <ActionButton className="synod-button synod-primary" disabled={busy || !reply.trim()}>
              Start interview <ArrowRight size={16} />
            </ActionButton>
          </div>
        </form>
      </div>
    </section>
  );
}

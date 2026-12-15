import { useLayoutEffect, useRef } from 'react';
import { Check, FileCode2, X } from 'lucide-react';
import type { ReviewFileEntry } from '@synod/shared/workflows/reviewModel';

type Props = {
  files: ReviewFileEntry[];
  active: string;
  reviewed: Record<string, string>;
  select(path: string): void;
  close(path: string): void;
};

export function ReviewTabs({ files, active, reviewed, select, close }: Props) {
  const strip = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const host = strip.current;
    const tab = host?.querySelector<HTMLElement>('[aria-current]');
    if (!host || !tab) return;
    const delta = tab.offsetLeft - host.scrollLeft;
    if (delta < 0) host.scrollLeft = tab.offsetLeft;
    else if (delta + tab.offsetWidth + 32 > host.clientWidth)
      host.scrollLeft += delta + tab.offsetWidth + 32 - host.clientWidth;
  }, [active, files.length]);
  return <nav ref={strip} aria-label="Open files" className="rc-tabs" onKeyDown={event => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const i = files.findIndex(f => f.path === active);
    const target = event.key === 'ArrowRight' ? i + 1 : event.key === 'ArrowLeft' ? i - 1 :
      event.key === 'Home' ? 0 : event.key === 'End' ? files.length - 1 : null;
    if (target === null) return;
    event.preventDefault();
    const index = (target + files.length) % files.length;
    select(files[index].path);
    strip.current?.querySelectorAll<HTMLButtonElement>('.rc-tab')[index].focus();
  }}>
    {files.map(file => <div key={file.path} data-selected={active === file.path}>
      <button type="button" className="rc-tab" aria-current={active === file.path || undefined}
        title={file.path} aria-label={file.path} onClick={() => select(file.path)}>
        {reviewed[file.path] === file.fingerprint ? <Check size={14}/> : <FileCode2 size={14}/>}
        <span className="truncated">{file.name}</span>
      </button>
      {files.length > 1 && <button type="button" title={'Close ' + file.path} aria-label={'Close ' + file.path}
        onClick={() => {
          close(file.path);
          requestAnimationFrame(() => strip.current?.querySelector<HTMLButtonElement>('[aria-current]')?.focus());
        }}><X size={13}/></button>}
    </div>)}
  </nav>;
}

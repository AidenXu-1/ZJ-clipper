import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { VaultProfile } from '@/utils/types';
import { ServiceLogo } from '@/components/ServiceLogo';
import { Icon } from './Icon';

type Props = {
  profiles: VaultProfile[];
  currentId?: string;
  open: boolean;
  disabled: boolean;
  onOpenChange(open: boolean): void;
  onSelect(id: string): void;
  onManage(): void;
  children: ReactNode;
};

export function TargetDropdown({ profiles, currentId, open, disabled, onOpenChange, onSelect, onManage, children }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const options = useRef<Array<HTMLButtonElement | null>>([]);
  const selected = Math.max(0, profiles.findIndex(p => p.id === currentId));
  const [focusedIndex, setFocusedIndex] = useState(selected);

  function focusOption(index: number) {
    setFocusedIndex(index);
    const option = options.current[index];
    option?.focus({ preventScroll: true });
    option?.scrollIntoView({ block: 'nearest' });
  }

  function close(restoreFocus = false) {
    onOpenChange(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!open) return;
    focusOption(selected);
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onOpenChange(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open, selected, onOpenChange]);

  useEffect(() => {
    if (disabled && open) onOpenChange(false);
  }, [disabled, open, onOpenChange]);

  return <div className={'destination-picker' + (open ? ' expanded' : '')} ref={root}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) close(); }}
    onKeyDown={event => {
      if (event.key === 'Escape' && open) {
        event.preventDefault(); event.stopPropagation(); close(true);
      }
    }}>
    <button className="destination" ref={trigger} disabled={disabled}
      aria-haspopup="listbox" aria-controls={open ? 'save-target-list' : undefined} aria-expanded={open}
      onClick={() => onOpenChange(!open)}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); onOpenChange(true);
        }
      }}>{children}</button>
    {open && <div className="destination-menu">
      <div className="target-list" id="save-target-list" role="listbox" aria-label="保存目标列表"
        onKeyDown={event => {
          const index = options.current.findIndex(option => option === document.activeElement);
          let next = index;
          if (event.key === 'ArrowDown') next = (index + 1) % profiles.length;
          else if (event.key === 'ArrowUp') next = (index - 1 + profiles.length) % profiles.length;
          else if (event.key === 'Home') next = 0;
          else if (event.key === 'End') next = profiles.length - 1;
          else return;
          event.preventDefault(); event.stopPropagation(); focusOption(next);
        }}>
        {profiles.map((profile, index) => <button key={profile.id} role="option"
          ref={element => { options.current[index] = element; }}
          aria-selected={profile.id === currentId} tabIndex={index === focusedIndex ? 0 : -1}
          className={'target-option' + (profile.id === currentId ? ' chosen' : '')}
          onClick={() => { close(true); onSelect(profile.id); }}>
          <span className={'service-icon ' + (profile.saveMethod === 'feishu' ? 'feishu' : 'obsidian')}>
            <ServiceLogo service={profile.saveMethod === 'feishu' ? 'feishu' : 'obsidian'} size={21}/>
          </span>
          <span className="target-option-copy"><strong>{profile.vaultName || '未命名目标'}</strong>
            <span>{profile.saveMethod === 'feishu'
              ? `飞书 · ${profile.feishuSpaceName || '未选择知识库'} / ${profile.feishuParentTitle || '根目录'}`
              : `Obsidian · ${profile.defaultFolder || '仓库根目录'} · ${profile.saveMethod === 'rest' ? '本机保存' : '链接保存'}`}</span>
          </span>
          {profile.id === currentId && <Icon name="check" size={17}/>}
        </button>)}
      </div>
      <button className="manage-targets" onClick={() => { close(); onManage(); }}><Icon name="settings" size={15}/>管理保存目标</button>
    </div>}
  </div>;
}

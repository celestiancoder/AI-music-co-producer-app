// Collapsible sidebar. Expanded: icon and label. Collapsed: icon only, and the label moves to a tooltip.
// The label stays in the DOM when collapsed, so screen readers still hear it.
import type { MouseEvent, ReactNode } from 'react';
import { FolderIcon, HomeIcon, SparkIcon, StudioIcon, UserIcon } from '../ui/Icons';
import { VIEW_HASH, type View } from './useHashRoute';

export const SIDEBAR_ID = 'app-sidebar';

interface Props {
  collapsed: boolean;
  view: View;
  onNavigate: (view: View) => void;
  onOpenProjects: () => void;
  onOpenDemo: () => void;
  onOpenProfile: () => void;
}

function ItemBody({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <>
      {icon}
      <span className="sidebar-label">{label}</span>
    </>
  );
}

export function Sidebar({ collapsed, view, onNavigate, onOpenProjects, onOpenDemo, onOpenProfile }: Props) {
  const tip = (label: string) => (collapsed ? label : undefined);

  const link = (target: View, label: string, icon: ReactNode) => (
    <a
      href={VIEW_HASH[target]}
      className="sidebar-item"
      aria-current={view === target ? 'page' : undefined}
      title={tip(label)}
      onClick={(e: MouseEvent) => {
        e.preventDefault();
        onNavigate(target);
      }}
    >
      <ItemBody icon={icon} label={label} />
    </a>
  );

  const action = (label: string, icon: ReactNode, onClick: () => void) => (
    <button type="button" className="sidebar-item btn-ghost" title={tip(label)} onClick={onClick}>
      <ItemBody icon={icon} label={label} />
    </button>
  );

  return (
    <div id={SIDEBAR_ID} className="sidebar" data-collapsed={collapsed}>
      <nav aria-label="Main" className="sidebar-nav">
        <ul className="sidebar-list">
          <li>{link('home', 'Home', <HomeIcon />)}</li>
          <li>{link('studio', 'Studio', <StudioIcon />)}</li>
          <li>{action('Projects', <FolderIcon />, onOpenProjects)}</li>
          <li>{action('Demo', <SparkIcon />, onOpenDemo)}</li>
        </ul>
        <ul className="sidebar-list sidebar-bottom">
          <li>{action('Profile', <UserIcon />, onOpenProfile)}</li>
        </ul>
      </nav>
    </div>
  );
}

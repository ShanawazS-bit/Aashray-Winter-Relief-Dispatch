import { Link } from 'react-router-dom';
import { useI18n } from '../../lib/i18n';
import {
  BellIcon,
  BoxTrackIcon,
  BuildingIcon,
  HomeIcon,
  MapPinIcon,
  NavigationIcon,
  PhoneAlertIcon,
  ShieldCheckIcon,
} from './Icons';

export interface BottomNavItem {
  id: string;
  label: string;
  to?: string;
  onClick?: () => void;
  icon: 'home' | 'map' | 'track' | 'helplines' | 'alerts' | 'active' | 'shelters' | 'trusted';
}

export interface BottomNavProps {
  mode: 'citizen' | 'staff';
  activeId: string;
  items?: BottomNavItem[];
}

const CITIZEN_ITEMS: BottomNavItem[] = [
  { id: 'home', label: 'Home', to: '/', icon: 'home' },
  { id: 'map', label: 'Map', to: '/map', icon: 'map' },
  { id: 'track', label: 'Track', to: '/track', icon: 'track' },
  { id: 'helplines', label: 'Helplines', to: '/helplines', icon: 'helplines' },
];

const STAFF_ITEMS: BottomNavItem[] = [
  { id: 'alerts', label: 'Alerts', to: '/volunteer', icon: 'alerts' },
  { id: 'active', label: 'Active', to: '/volunteer', icon: 'active' },
  { id: 'map', label: 'Map', to: '/coordinator', icon: 'map' },
  { id: 'shelters', label: 'Shelters', to: '/caretaker', icon: 'shelters' },
  { id: 'trusted', label: 'Trusted', to: '/coordinator', icon: 'trusted' },
];

function renderIcon(icon: BottomNavItem['icon']) {
  switch (icon) {
    case 'home':
      return <HomeIcon size={21} />;
    case 'map':
      return <MapPinIcon size={21} />;
    case 'track':
      return <BoxTrackIcon size={21} />;
    case 'helplines':
      return <PhoneAlertIcon size={21} />;
    case 'alerts':
      return <BellIcon size={21} />;
    case 'active':
      return <NavigationIcon size={21} />;
    case 'shelters':
      return <BuildingIcon size={21} />;
    case 'trusted':
      return <ShieldCheckIcon size={21} />;
  }
}

export function BottomNav({ mode, activeId, items }: BottomNavProps) {
  const { t } = useI18n();
  const list = items ?? (mode === 'citizen' ? CITIZEN_ITEMS : STAFF_ITEMS);
  const gridClass = list.length >= 5 ? 'nb-bottomnav--5' : 'nb-bottomnav--4';

  return (
    <nav className={`nb-bottomnav ${gridClass}`} aria-label={mode === 'citizen' ? 'Citizen navigation' : 'Staff navigation'}>
      {list.map((item) => {
        const isActive = item.id === activeId;
        const cls = `nb-navitem ${isActive ? 'nb-navitem--active' : ''}`;
        const content = (
          <>
            {renderIcon(item.icon)}
            <span>{t(item.label)}</span>
          </>
        );
        if (item.onClick) {
          return (
            <button key={item.id} type="button" className={cls} onClick={item.onClick} aria-current={isActive ? 'page' : undefined}>
              {content}
            </button>
          );
        }
        return (
          <Link key={item.id} to={item.to ?? '/'} className={cls} aria-current={isActive ? 'page' : undefined}>
            {content}
          </Link>
        );
      })}
    </nav>
  );
}

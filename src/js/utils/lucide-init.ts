import { createIcons, icons } from 'lucide';

const initLucideIcons = () => {
  createIcons({ icons });
};

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLucideIcons, {
      once: true,
    });
  } else {
    initLucideIcons();
  }
}

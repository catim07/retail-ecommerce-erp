import React, { useState, useEffect } from 'react';
import { useAppDispatch, useAppSelector } from '../../store';
import { useNavigate, useLocation } from 'react-router-dom';
import AdminBranchFilter from '../../admin/components/AdminBranchFilter';
import { adminLogout, setAdminBranch } from '../../admin/slices/adminAuthSlice';
import { hasPermission } from '../../admin/utils/permission';
import { toast } from '../Toast/toastEvent';
import { useTranslation } from 'react-i18next';
import LanguageSwitcher from '../../component/Header/LanguageSwitcher';
import { AdminNotificationDropdown } from './AdminNotificationDropdown';

interface AdminHeaderProps {
  onToggleMobileMenu?: () => void;
}

const AdminHeader: React.FC<AdminHeaderProps> = ({ onToggleMobileMenu }) => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const { adminBranchId, admin } = useAppSelector(state => state.adminAuth);
  const { t } = useTranslation();

  const [search, setSearch] = useState('');
  const [isDarkMode, setIsDarkMode] = useState(false);

  useEffect(() => {
    if (document.documentElement.classList.contains('dark')) {
      setIsDarkMode(true);
    }
  }, []);

  const handleLogout = () => {
    dispatch(adminLogout());
    navigate('/admin/login');
  };

  const handleSearch = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && search.trim()) {
      const q = search.trim();
      const looksLikeOrder = q.startsWith('#') || /^[a-f0-9]{24}$/i.test(q) || /^ord/i.test(q);
      const onProductsPage = location.pathname.startsWith('/admin/products');
      if (onProductsPage && !looksLikeOrder && hasPermission(admin, 'products.read')) {
        navigate(`/admin/products?q=${encodeURIComponent(q)}`);
      } else {
        navigate(`/admin/orders?q=${encodeURIComponent(q)}`);
      }
    }
  };

  const toggleDarkMode = () => {
    const isDark = document.documentElement.classList.toggle('dark');
    setIsDarkMode(isDark);
  };

  return (
    <header className="fixed top-0 right-0 left-0 lg:left-64 h-16 z-30 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-100 dark:border-slate-800 flex justify-between items-center gap-2 px-3 sm:px-6 lg:px-8 transition-colors">
      <div className="flex items-center gap-2 sm:gap-4 flex-1 min-w-0">
        {onToggleMobileMenu && (
          <button
            type="button"
            onClick={onToggleMobileMenu}
            aria-label="Mở menu điều hướng"
            className="lg:hidden p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors shrink-0"
          >
            <span className="material-symbols-outlined text-2xl leading-none block">menu</span>
          </button>
        )}

        <div className="relative hidden sm:flex w-full max-w-xs md:max-w-sm items-center">
          <div className="absolute left-0 top-0 h-full w-10 flex items-center justify-center pointer-events-none">
            <span className="material-symbols-outlined text-slate-400 text-sm leading-none">search</span>
          </div>
          <input
            className="w-full bg-surface-container-low dark:bg-slate-800 border-none rounded-full py-2 pl-10 pr-4 text-sm focus:ring-2 focus:ring-primary/20 transition-all outline-none dark:text-white"
            placeholder={t('admin.searchPlaceholder', 'Tìm đơn hàng, sản phẩm...')}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={handleSearch}
          />
        </div>
        <div className="min-w-0 max-w-[180px] sm:max-w-[240px] flex-1 sm:flex-initial">
          <AdminBranchFilter 
            value={adminBranchId || 'ALL'} 
            onChange={(bId) => dispatch(setAdminBranch(bId))} 
            className="w-full rounded-full py-1.5 px-3 text-xs sm:text-sm truncate"
          />
        </div>
      </div>

      <div className="flex items-center gap-2 sm:gap-4 shrink-0">
        <div className="flex items-center gap-1 sm:gap-2">
          <AdminNotificationDropdown />
          <button onClick={() => toast.info(t('admin.supportUpdating', { defaultValue: 'Hỗ trợ IT nội bộ: 1800 599 907' }))} className="hidden md:inline-flex p-2 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg text-slate-500 transition-colors">
            <span className="material-symbols-outlined leading-none block">help_outline</span>
          </button>
          <button onClick={toggleDarkMode} className="p-2 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg text-slate-500 transition-colors" title={isDarkMode ? t('admin.darkModeOff', { defaultValue: 'Trang sáng' }) : t('admin.darkModeOn', { defaultValue: 'Trang tối' })}>
            <span className="material-symbols-outlined leading-none block">{isDarkMode ? 'light_mode' : 'dark_mode'}</span>
          </button>
        </div>

        <div className="hidden sm:block">
          <LanguageSwitcher variant={isDarkMode ? 'dark' : 'light'} />
        </div>

        <button 
          onClick={handleLogout}
          aria-label={t('admin.logout', 'Đăng xuất')}
          className="bg-primary hover:bg-primary-container text-white px-3 sm:px-5 py-2 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 sm:gap-2 transition-all active:scale-95 shadow-lg shadow-primary/20"
        >
          <span className="material-symbols-outlined text-sm leading-none block">logout</span>
          <span className="hidden sm:inline">{t('admin.logout')}</span>
        </button>
      </div>
    </header>
  );
};

export default AdminHeader;

import React, { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAppDispatch, useAppSelector } from '../../store';
import { adminLogin, clearAdminError } from '../slices/adminAuthSlice';
import { hasPermission } from '../utils/permission';
import BrandLogo from '../../components/BrandLogo';
import { toast } from '../../components/Toast/toastEvent';

const AdminLogin: React.FC = () => {
  const { i18n } = useTranslation();
  const currentLang = i18n.language || 'vi';

  const translations: Record<string, Record<string, string>> = {
    vi: {
      title: 'Hệ thống Quản trị Master',
      subtitle: 'Vui lòng đăng nhập để tiếp tục điều hành hệ thống.',
      emailLabel: 'Email hoặc Admin ID',
      passwordLabel: 'Mật khẩu',
      rememberMe: 'Ghi nhớ phiên đăng nhập',
      forgotPassword: 'Quên mật khẩu?',
      loginBtn: 'Đăng nhập hệ thống',
      loggingIn: 'Đang đăng nhập...',
      contactSupport: 'Vui lòng liên hệ Bộ phận IT nếu gặp sự cố truy cập.',
      invalidEmail: 'Vui lòng nhập email hợp lệ'
    },
    en: {
      title: 'Master Administration System',
      subtitle: 'Please log in to continue system operations.',
      emailLabel: 'Email or Admin ID',
      passwordLabel: 'Password',
      rememberMe: 'Remember session',
      forgotPassword: 'Forgot password?',
      loginBtn: 'System Log In',
      loggingIn: 'Logging in...',
      contactSupport: 'Please contact the IT Department if you encounter access issues.',
      invalidEmail: 'Please enter a valid email address'
    },
    ja: {
      title: 'マスター管理システム',
      subtitle: 'システム運用を継続するにはログインしてください。',
      emailLabel: 'メールまたは管理者ID',
      passwordLabel: 'パスワード',
      rememberMe: 'セッションを記憶する',
      forgotPassword: 'パスワードをお忘れですか？',
      loginBtn: 'システムログイン',
      loggingIn: 'ログイン中...',
      contactSupport: 'アクセスに問題が発生した場合は、IT部門にお問い合わせください。',
      invalidEmail: '有効なメールアドレスを入力してください'
    }
  };

  const tLocal = (key: string) => {
    return translations[currentLang]?.[key] || translations['vi'][key];
  };

  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState(() => localStorage.getItem('admin_remembered_email') || '');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(() => Boolean(localStorage.getItem('admin_remembered_email')));
  const [emailError, setEmailError] = useState('');
  
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const { status, error } = useAppSelector((state) => state.adminAuth);

  const validateEmail = (val: string) => {
    if (!val) {
      setEmailError('');
      return false;
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(val)) {
      setEmailError(tLocal('invalidEmail'));
      return false;
    }
    setEmailError('');
    return true;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      dispatch(clearAdminError());
      return;
    }

    if (!validateEmail(email)) {
      return;
    }

    if (rememberMe) {
      localStorage.setItem('admin_remembered_email', email.trim());
    } else {
      localStorage.removeItem('admin_remembered_email');
    }

    const resultAction = await dispatch(adminLogin({ email, password }));
    if (adminLogin.fulfilled.match(resultAction)) {
      const loggedInAdmin = resultAction.payload.admin;
      const isShipper =
        String(loggedInAdmin?.role_key || loggedInAdmin?.role || '').toLowerCase() === 'shipper' ||
        Number(loggedInAdmin?.role_id) === 6;

      const params = new URLSearchParams(location.search);
      const redirectParam = params.get('redirect') || '';
      const safeRedirect =
        redirectParam.startsWith('/admin') && !redirectParam.startsWith('/admin/login')
          ? redirectParam
          : '';

      if (isShipper || !hasPermission(loggedInAdmin, 'dashboard.read')) {
        navigate(safeRedirect || '/admin/orders', { replace: true });
      } else {
        navigate(safeRedirect || '/admin/dashboard', { replace: true });
      }
    }
  };

  return (
    <div className="relative min-h-screen bg-surface text-on-surface flex flex-col items-center justify-center overflow-hidden font-body antialiased">
      {/* Background Texture */}
      <div className="absolute inset-0 bg-subtle-pattern pointer-events-none" />
      
      {/* Animated Orbs */}
      <div className="absolute -top-24 -left-24 w-96 h-96 bg-primary/5 rounded-full blur-3xl" />
      <div className="absolute -bottom-24 -right-24 w-96 h-96 bg-secondary-container/20 rounded-full blur-3xl" />

      <main className="relative z-10 w-full max-w-[480px] px-6">
        {/* Logo & Branding */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center mb-4">
            <BrandLogo variant="onLight" size="lg" subtitle="Admin & Delivery Portal" />
          </div>
          <h1 className="text-on-surface font-headline text-2xl font-bold tracking-tight mb-2">
            {tLocal('title')}
          </h1>
          <p className="text-secondary text-sm font-medium opacity-70">
            {tLocal('subtitle')}
          </p>
        </div>

        {/* Login Card */}
        <div className="bg-surface-container-lowest rounded-xl shadow-[0_20px_40px_rgba(25,28,30,0.06)] p-10">
          <form className="space-y-6" onSubmit={handleSubmit}>
            {error && (
              <div className="bg-red-50 border border-red-200 text-red-600 p-3 rounded-lg text-sm text-center font-medium">
                {error}
              </div>
            )}
            
            {/* Admin ID / Email */}
            <div className="space-y-2">
              <label className="block text-on-surface text-xs font-bold uppercase tracking-wider">
                {tLocal('emailLabel')}
              </label>
              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-secondary">
                  <span className="material-symbols-outlined text-[20px]">person</span>
                </div>
                <input
                  className={`w-full bg-surface-container-low border rounded-xl py-3.5 pl-11 pr-4 text-on-surface text-sm focus:ring-2 focus:ring-primary/20 transition-all outline-none placeholder:text-secondary/50 ${
                    emailError ? 'border-red-500' : 'border-transparent'
                  }`}
                  placeholder="admin@lottemart.vn"
                  type="text"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (emailError) validateEmail(e.target.value);
                    if (error) dispatch(clearAdminError());
                  }}
                  onBlur={(e) => validateEmail(e.target.value)}
                  required
                />
              </div>
              {emailError && (
                <p className="text-xs text-red-500 font-medium">{emailError}</p>
              )}
            </div>

            {/* Password */}
            <div className="space-y-2">
              <div className="flex justify-between items-center">
                <label className="block text-on-surface text-xs font-bold uppercase tracking-wider">
                  {tLocal('passwordLabel')}
                </label>
              </div>
              <div className="relative group">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-secondary">
                  <span className="material-symbols-outlined text-[20px]">lock</span>
                </div>
                <input
                  className="w-full bg-surface-container-low border border-transparent rounded-xl py-3.5 pl-11 pr-12 text-on-surface text-sm focus:ring-2 focus:ring-primary/20 transition-all outline-none placeholder:text-secondary/50"
                  placeholder="••••••••"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (error) dispatch(clearAdminError());
                  }}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-0 right-0 pr-4 flex items-center text-secondary hover:text-primary transition-colors"
                >
                  <span className="material-symbols-outlined text-[20px]">
                    {showPassword ? 'visibility_off' : 'visibility'}
                  </span>
                </button>
              </div>
            </div>

            {/* Remember + Forgot */}
            <div className="flex items-center justify-between py-1">
              <label className="flex items-center gap-3 cursor-pointer group">
                <input
                  className="peer h-5 w-5 rounded border-none bg-surface-container-high text-primary focus:ring-primary/20 transition-all cursor-pointer"
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                />
                <span className="text-sm text-secondary font-medium group-hover:text-on-surface transition-colors">
                  {tLocal('rememberMe')}
                </span>
              </label>
              <button
                type="button"
                onClick={() => toast.info('Vui lòng liên hệ quản trị viên hệ thống (IT Helpdesk: 1800 599 907) để cấp lại mật khẩu nội bộ.')}
                className="text-sm font-semibold text-primary hover:text-primary-container transition-colors cursor-pointer"
              >
                {tLocal('forgotPassword')}
              </button>
            </div>

            {/* Login Button */}
            <button
              type="submit"
              disabled={status === 'loading'}
              className="w-full bg-primary hover:bg-primary-container text-white font-bold py-4 rounded-xl shadow-lg shadow-primary/20 hover:shadow-xl hover:shadow-primary/30 active:scale-[0.98] transition-all flex items-center justify-center gap-2 disabled:opacity-70 disabled:cursor-not-allowed"
            >
              {status === 'loading' ? tLocal('loggingIn') : tLocal('loginBtn')}
              <span className="material-symbols-outlined text-[20px]">{status === 'loading' ? 'hourglass_empty' : 'login'}</span>
            </button>
          </form>
        </div>

        {/* Footer Info */}
        <footer className="mt-10 text-center space-y-4">
          <p className="text-sm text-secondary font-medium">
            {tLocal('contactSupport')}
          </p>
          <div className="flex items-center justify-center gap-4 text-slate-500">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 border border-slate-200 text-[11px] font-bold">
              <span className="material-symbols-outlined text-[16px] text-emerald-600">verified_user</span>
              TLS / RBAC Protected
            </span>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 border border-slate-200 text-[11px] font-bold">
              <span className="material-symbols-outlined text-[16px] text-primary">shield_lock</span>
              Enterprise Portal
            </span>
          </div>
          <p className="text-[10px] text-secondary/60 font-medium tracking-widest uppercase">
            © {new Date().getFullYear()} Lotte Mart Vietnam • Internal Security Protocol
          </p>
        </footer>
      </main>

      {/* Floating Support Button */}
      <div className="fixed bottom-6 right-6">
        <button
          type="button"
          onClick={() => toast.info('Hỗ trợ kỹ thuật nội bộ IT: support@lottemart.vn • Hotline 1800 599 907')}
          title="Hỗ trợ kỹ thuật IT"
          className="h-12 w-12 bg-surface-container-lowest text-secondary rounded-full shadow-lg border border-surface-container-high flex items-center justify-center hover:text-primary hover:shadow-xl transition-all cursor-pointer"
        >
          <span className="material-symbols-outlined text-[22px]">contact_support</span>
        </button>
      </div>
    </div>
  );
};

export default AdminLogin;

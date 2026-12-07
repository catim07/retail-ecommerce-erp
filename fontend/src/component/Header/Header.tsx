import React, { useState, useEffect, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import HeaderProfile from "./HeaderProfile";
import LanguageSwitcher from "./LanguageSwitcher";
import { useAppDispatch, useAppSelector } from "../../store";
import { loadBranches } from "../../slices/branchSlice";
import { selectCartCountForBranch } from "../../slices/cartSlice";
import BranchSelector from "./BranchSelector";
import { dataService } from "../../services/dataService";
import { setDefaultLanguageFromSettings } from "../../i18n";
import { getProductUrl } from "../../utils/productUrl";
import { fallbackProductImage, resolveImageUrl } from "../../utils/imageUrl";
import BrandLogo from "../../components/BrandLogo";

const Header: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [search, setSearch] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [categoryMenuOpen, setCategoryMenuOpen] = useState(false);
  const [categories, setCategories] = useState<any[]>([]);

  const location = useLocation();
  const navigate = useNavigate();
  const currentPath = location.pathname;
  const [settings, setSettings] = useState<any>(null);

  // Search Autocomplete state
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);
  const categoryMenuRef = useRef<HTMLDivElement>(null);

  // Branch & Auth/Cart state
  const { currentBranch, status: branchStatus } = useAppSelector((s) => s.branch);
  const { isAuthenticated } = useAppSelector((s) => s.auth);
  const currentBranchId = currentBranch
    ? String(currentBranch.id || (currentBranch as any)?._id || "")
    : "";
  const totalCartCount = useAppSelector((s) => selectCartCountForBranch(s, currentBranchId));

  useEffect(() => {
    if (branchStatus === "idle") dispatch(loadBranches());
  }, [dispatch, branchStatus]);

  useEffect(() => {
    dataService
      .getAdminSettings()
      .then((s) => {
        setSettings(s);
        if (s?.default_language) setDefaultLanguageFromSettings(s.default_language);
      })
      .catch(() => {});

    dataService
      .getCategories()
      .then((cats) => setCategories(Array.isArray(cats) ? cats.slice(0, 12) : []))
      .catch(() => {});
  }, []);

  const brandName = settings?.header_logo_text || settings?.brand_name || "LOTTE Mart";
  const brandLogoUrl = settings?.brand_logo_url || "";

  const navItems = [
    { label: t("nav.home"), path: "/home" },
    { label: t("nav.smartShopping"), path: "/smart-shopping" },
    { label: t("nav.about"), path: "/about" },
    { label: t("nav.products"), path: "/products" },
    { label: t("nav.shopAtHome"), path: "/shop-at-home" },
    { label: t("nav.promotions"), path: "/promotions" },
    { label: t("nav.featuredEvents"), path: "/featured-events" },
    { label: t("nav.entertainment"), path: "/lotte-fun-zone" },
  ];

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (search.trim()) {
      setShowSuggestions(false);
      navigate(`/search?q=${encodeURIComponent(search.trim())}`);
      setSearch("");
    }
  };

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
      if (categoryMenuRef.current && !categoryMenuRef.current.contains(e.target as Node)) {
        setCategoryMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    setMenuOpen(false);
    setCategoryMenuOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!search.trim()) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    const timer = setTimeout(async () => {
      setIsSearching(true);
      setShowSuggestions(true);
      try {
        const results = await dataService.searchProducts(search.trim(), currentBranchId);
        setSuggestions(results.slice(0, 5));
      } catch {
        setSuggestions([]);
      } finally {
        setIsSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [search, currentBranchId]);

  return (
    <header
      className="sticky top-0 z-50 text-white shadow-md transition-shadow"
      style={{
        background: "#C1121F",
        fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif",
      }}
    >
      {/* Maintenance Mode Banner */}
      {settings?.maintenance_mode && (
        <div className="bg-gradient-to-r from-amber-500 via-orange-500 to-amber-600 text-white text-center py-2 px-4 text-xs font-bold flex items-center justify-center gap-2 shadow-inner relative z-50 border-b border-orange-400">
          <span className="material-symbols-outlined text-[16px] animate-spin">construction</span>
          <span>
            {t("common.maintenanceModeActive") ||
              "Hệ thống đang bảo trì định kỳ. Một số tính năng đặt hàng/thanh toán tạm thời đóng."}
          </span>
        </div>
      )}

      {/* Top utility bar */}
      <div
        className="flex flex-wrap justify-between items-center gap-x-3 gap-y-1 px-3 sm:px-6 py-1.5 text-[11px] sm:text-xs text-white/90"
        style={{ background: "#9B0E17" }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <BranchSelector />
        </div>

        <div className="flex items-center gap-2.5 sm:gap-4 shrink-0">
          <Link
            to="/account/loyalty"
            className="hidden sm:inline-flex items-center gap-1 text-white/90 hover:text-white font-semibold transition-colors"
          >
            <span className="material-symbols-outlined text-[15px] text-amber-300">workspace_premium</span>
            <span>{t("nav.memberLotte")}</span>
          </Link>
          <span className="hidden sm:inline opacity-30">|</span>
          <Link
            to="/account/support"
            className="inline-flex items-center gap-1 text-white/90 hover:text-white font-semibold transition-colors"
          >
            <span className="material-symbols-outlined text-[15px]">support_agent</span>
            <span>{t("support.helpLink")}</span>
          </Link>
          <span className="opacity-30">|</span>
          <LanguageSwitcher />
        </div>
      </div>

      {/* Main header */}
      <div className="flex flex-col md:flex-row items-center py-2.5 md:py-3.5 px-3 sm:px-6 gap-2.5 md:gap-5 max-w-[1400px] mx-auto w-full relative">
        {/* Logo + Mobile controls */}
        <div className="flex items-center justify-between w-full md:w-auto shrink-0 gap-2">
          <Link to="/home" className="no-underline shrink-0" aria-label="Trang chủ LOTTE Mart">
            <BrandLogo
              logoUrl={brandLogoUrl}
              brandName={brandName}
              subtitle={t("common.vietnam")}
              variant="onRed"
              size="md"
            />
          </Link>

          <div className="flex items-center gap-1.5 md:hidden shrink-0">
            {!isAuthenticated && (
              <Link
                to="/cart"
                aria-label="Giỏ hàng"
                className="relative flex items-center justify-center w-9 h-9 rounded-xl bg-white/15 hover:bg-white/25 text-white transition-colors"
              >
                <span className="material-symbols-outlined text-[20px]">shopping_cart</span>
                {totalCartCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-red-900 text-[10px] font-black flex items-center justify-center">
                    {totalCartCount > 99 ? "99+" : totalCartCount}
                  </span>
                )}
              </Link>
            )}
            <HeaderProfile />
            <button
              type="button"
              onClick={() => setMenuOpen(!menuOpen)}
              aria-label="Mở menu điều hướng"
              className="flex items-center justify-center w-9 h-9 bg-[#9B0E17] hover:bg-[#850C13] text-white rounded-xl cursor-pointer active:scale-95 transition-transform"
            >
              <span className="material-symbols-outlined text-[20px] leading-none">
                {menuOpen ? "close" : "menu"}
              </span>
            </button>
          </div>
        </div>

        {/* Desktop Categories Dropdown Button */}
        <div ref={categoryMenuRef} className="hidden md:block relative shrink-0">
          <button
            type="button"
            onClick={() => setCategoryMenuOpen((v) => !v)}
            className="flex items-center bg-[#9B0E17] hover:bg-[#850C13] text-white px-4 py-2.5 rounded-xl cursor-pointer font-bold text-sm select-none gap-2 whitespace-nowrap transition-colors"
          >
            <span className="material-symbols-outlined text-[19px]">
              {categoryMenuOpen ? "close" : "grid_view"}
            </span>
            <span>{t("nav.categories")}</span>
          </button>

          {categoryMenuOpen && (
            <div className="absolute left-0 top-full mt-2 w-72 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 rounded-2xl shadow-2xl border border-slate-100 dark:border-slate-800 py-2 z-[1000] animate-fade-in">
              <div className="px-4 py-2 text-[11px] font-extrabold uppercase tracking-wider text-slate-400 border-b border-slate-100 dark:border-slate-800">
                Danh mục siêu thị
              </div>
              <div className="max-h-80 overflow-y-auto py-1">
                <Link
                  to="/products"
                  onClick={() => setCategoryMenuOpen(false)}
                  className="flex items-center justify-between px-4 py-2.5 text-sm font-bold text-[#C1121F] hover:bg-rose-50 dark:hover:bg-slate-800 transition-colors"
                >
                  <span className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-[18px]">storefront</span>
                    Tất cả sản phẩm
                  </span>
                  <span className="material-symbols-outlined text-[16px]">chevron_right</span>
                </Link>
                {categories.map((cat) => {
                  const catId = cat.id || cat._id;
                  return (
                    <Link
                      key={catId}
                      to={`/products?category=${encodeURIComponent(String(catId))}`}
                      onClick={() => setCategoryMenuOpen(false)}
                      className="flex items-center justify-between px-4 py-2 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                    >
                      <span className="truncate">{cat.name}</span>
                      <span className="material-symbols-outlined text-[16px] text-slate-400">
                        chevron_right
                      </span>
                    </Link>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Search Input */}
        <div ref={searchRef} className="w-full md:flex-1 relative">
          <form onSubmit={handleSearch} className="w-full relative">
            <input
              id="header-product-search"
              name="q"
              type="search"
              aria-label={t("nav.searchPlaceholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onFocus={() => {
                if (search.trim()) setShowSuggestions(true);
              }}
              placeholder={t("nav.searchPlaceholder")}
              className="w-full py-2.5 pl-4 pr-12 rounded-xl border-none text-sm font-semibold outline-none bg-white text-slate-900 placeholder-slate-400 focus:ring-2 focus:ring-amber-300/70 transition-all shadow-inner"
            />
            <button
              type="submit"
              aria-label="Tìm kiếm"
              className="absolute right-1 top-1 bottom-1 bg-[#C1121F] hover:bg-[#A50F18] border-none text-white rounded-lg px-3 cursor-pointer transition-colors flex items-center justify-center"
            >
              <span className="material-symbols-outlined text-[20px]">search</span>
            </button>
          </form>

          {/* Autocomplete Dropdown */}
          {showSuggestions && search.trim() && (
            <div className="absolute top-full left-0 right-0 mt-2 bg-white rounded-2xl shadow-2xl border border-slate-100 overflow-hidden z-[1000]">
              {isSearching ? (
                <div className="p-4 text-center text-slate-500 text-sm flex items-center justify-center gap-2">
                  <span className="material-symbols-outlined animate-spin text-slate-400 text-[18px]">
                    progress_activity
                  </span>
                  {t("common.searching")}
                </div>
              ) : suggestions.length > 0 ? (
                <div>
                  {suggestions.map((item, idx) => (
                    <Link
                      key={item.id || item._id || idx}
                      to={getProductUrl(item)}
                      onClick={() => {
                        setShowSuggestions(false);
                        setSearch("");
                      }}
                      className="flex items-center p-3 hover:bg-slate-50 border-b border-slate-100 last:border-none transition-colors no-underline text-slate-800"
                    >
                      <img
                        src={resolveImageUrl(item.image) || fallbackProductImage}
                        alt={item.name}
                        className="w-11 h-11 object-contain p-1 mr-3 rounded-lg bg-white border border-slate-100 shrink-0"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).src = fallbackProductImage;
                        }}
                      />
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-bold text-slate-800 truncate">{item.name}</div>
                        <div className="text-xs text-[#C1121F] font-extrabold mt-0.5">
                          {item.promotion_price ? (
                            <>
                              {Number(item.promotion_price).toLocaleString("vi-VN")}₫
                              <span className="text-slate-400 line-through text-[10px] ml-1.5 font-normal">
                                {Number(item.price).toLocaleString("vi-VN")}₫
                              </span>
                            </>
                          ) : (
                            `${Number(item.price || 0).toLocaleString("vi-VN")}₫`
                          )}
                        </div>
                      </div>
                    </Link>
                  ))}
                  <button
                    type="button"
                    onClick={handleSearch}
                    className="w-full p-3 text-center bg-slate-50 hover:bg-slate-100 text-[#C1121F] text-xs font-bold cursor-pointer border-t border-slate-100 transition-colors"
                  >
                    {t("common.viewAllResults", { query: search })}
                  </button>
                </div>
              ) : (
                <div className="p-4 text-center text-slate-500 text-sm">
                  {t("common.noSearchResults")}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Desktop Cart (for logged-out users) + Profile */}
        <div className="hidden md:flex items-center gap-3 shrink-0">
          {!isAuthenticated && (
            <Link
              to="/cart"
              aria-label="Giỏ hàng"
              className="relative inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-sm font-bold transition-colors whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-[20px]">shopping_cart</span>
              <span className="hidden lg:inline">Giỏ hàng</span>
              {totalCartCount > 0 && (
                <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-red-900 text-[10px] font-black flex items-center justify-center">
                  {totalCartCount > 99 ? "99+" : totalCartCount}
                </span>
              )}
            </Link>
          )}
          <HeaderProfile />
        </div>
      </div>

      {/* Desktop Nav */}
      <nav
        className="hidden md:block"
        style={{ background: "#A50F18", borderTop: "1px solid rgba(255,255,255,0.1)" }}
      >
        <div className="flex gap-0 max-w-[1400px] mx-auto px-6 overflow-x-auto">
          {navItems.map((item) => {
            const isActive =
              currentPath === item.path ||
              (item.path === "/home" && currentPath === "/") ||
              (item.path === "/products" && currentPath.startsWith("/products"));
            return (
              <Link
                key={item.path}
                to={item.path}
                className="transition-colors block py-2.5 px-4 text-sm whitespace-nowrap no-underline"
                style={{
                  color: isActive ? "#FFD60A" : "rgba(255,255,255,0.92)",
                  fontWeight: isActive ? 800 : 600,
                  borderBottom: isActive ? "3px solid #FFD60A" : "3px solid transparent",
                  background: isActive ? "rgba(255,214,10,0.14)" : "transparent",
                }}
              >
                {item.label}
              </Link>
            );
          })}
        </div>
      </nav>

      {/* Mobile Navigation Drawer */}
      {menuOpen && (
        <div
          className="md:hidden p-3 flex flex-col gap-1 border-t border-white/10"
          style={{ background: "#A50F18" }}
        >
          {!isAuthenticated && (
            <div className="grid grid-cols-2 gap-2 pb-2 mb-2 border-b border-white/15">
              <Link
                to="/login"
                onClick={() => setMenuOpen(false)}
                className="py-2 px-3 rounded-xl bg-white/15 text-white text-center text-xs font-bold no-underline"
              >
                {t("userMenu.login")}
              </Link>
              <Link
                to="/register"
                onClick={() => setMenuOpen(false)}
                className="py-2 px-3 rounded-xl bg-[#FFD60A] text-slate-900 text-center text-xs font-extrabold no-underline"
              >
                {t("userMenu.register")}
              </Link>
            </div>
          )}
          {navItems.map((item) => {
            const isActive =
              currentPath === item.path || (item.path === "/home" && currentPath === "/");
            return (
              <Link
                key={item.path}
                to={item.path}
                onClick={() => setMenuOpen(false)}
                className="py-2.5 px-4 rounded-xl hover:bg-white/10 transition-colors text-sm font-bold block no-underline"
                style={{ color: isActive ? "#FFD60A" : "white" }}
              >
                {item.label}
              </Link>
            );
          })}
        </div>
      )}
    </header>
  );
};

export default Header;

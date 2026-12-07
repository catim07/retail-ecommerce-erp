import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { dataService } from "../../services/dataService";
import BrandLogo from "../../components/BrandLogo";

function Footer() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<any>(null);

  useEffect(() => {
    dataService.getAdminSettings().then(setSettings).catch(() => {});
  }, []);

  const phone = settings?.support_phone || "1800 599 907";
  const email = settings?.support_email || "cskh@lottemart.vn";
  const brand = settings?.brand_name || "LOTTE Mart";
  const headerText = settings?.header_logo_text || settings?.brand_name || "LOTTE Mart";
  const brandLogoUrl = settings?.brand_logo_url || "";
  const currentYear = new Date().getFullYear();

  const supportLinks = [
    { label: t("footer.supportCenter"), to: "/account/support" },
    { label: t("footer.shoppingGuide"), to: "/shop-at-home" },
    { label: t("footer.returnPolicy"), to: "/account/support" },
    { label: t("footer.shippingPolicy"), to: "/account/orders" },
    { label: t("footer.faq"), to: "/account/support" },
  ];

  const aboutLinks = [
    { label: t("footer.introduction"), to: "/about" },
    { label: t("footer.newsEvents"), to: "/featured-events" },
    { label: t("nav.promotions"), to: "/promotions" },
    { label: t("footer.partnership"), to: "/about" },
  ];

  const contactItems = [
    { icon: "call", label: `${phone} (${t("footer.phoneFree")})`, href: `tel:${phone.replace(/\s+/g, "")}` },
    { icon: "mail", label: email, href: `mailto:${email}` },
    { icon: "location_on", label: t("footer.location") },
    { icon: "schedule", label: t("footer.workingHours") },
  ];

  return (
    <footer
      className="bg-zinc-950 text-zinc-300 mt-14 border-t border-zinc-800/80 w-full overflow-hidden"
      style={{ fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif" }}
    >
      <div className="max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-12 pb-8">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-8 lg:gap-10 pb-10">
          {/* Brand Info */}
          <div className="sm:col-span-2 lg:col-span-5">
            <div className="mb-4">
              <BrandLogo
                logoUrl={brandLogoUrl}
                brandName={headerText}
                subtitle="Siêu thị trực tuyến chính hãng"
                variant="onDark"
                size="lg"
              />
            </div>
            <p className="text-sm leading-relaxed text-zinc-400 mb-5 max-w-md">
              {t("footer.description", { brand })}
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              {[
                { label: "Facebook", icon: "public", to: "/featured-events" },
                { label: "Khuyến mãi", icon: "local_offer", to: "/promotions" },
                { label: "Mua sắm thông minh", icon: "auto_awesome", to: "/smart-shopping" },
                { label: "Hỗ trợ", icon: "support_agent", to: "/account/support" },
              ].map((social) => (
                <Link
                  key={social.label}
                  to={social.to}
                  aria-label={social.label}
                  title={social.label}
                  className="w-9 h-9 rounded-full bg-zinc-800 hover:bg-[#C1121F] text-zinc-200 hover:text-white flex items-center justify-center transition-colors no-underline"
                >
                  <span className="material-symbols-outlined text-[18px]">{social.icon}</span>
                </Link>
              ))}
            </div>
          </div>

          {/* Customer Support */}
          <div className="lg:col-span-2">
            <h4 className="text-white text-sm font-extrabold uppercase tracking-wider mb-4 pb-2 border-b-2 border-[#C1121F] inline-block">
              {t("footer.customerSupport")}
            </h4>
            <ul className="space-y-2.5 list-none p-0 m-0">
              {supportLinks.map((item) => (
                <li key={item.label}>
                  <Link
                    to={item.to}
                    className="text-sm text-zinc-300 hover:text-white transition-colors no-underline block"
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* About LOTTE Mart */}
          <div className="lg:col-span-2">
            <h4 className="text-white text-sm font-extrabold uppercase tracking-wider mb-4 pb-2 border-b-2 border-[#C1121F] inline-block">
              {t("footer.aboutLotte")}
            </h4>
            <ul className="space-y-2.5 list-none p-0 m-0">
              {aboutLinks.map((item) => (
                <li key={item.label}>
                  <Link
                    to={item.to}
                    className="text-sm text-zinc-300 hover:text-white transition-colors no-underline block"
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Contact */}
          <div className="sm:col-span-2 lg:col-span-3">
            <h4 className="text-white text-sm font-extrabold uppercase tracking-wider mb-4 pb-2 border-b-2 border-[#C1121F] inline-block">
              {t("footer.contact")}
            </h4>
            <ul className="space-y-3 list-none p-0 m-0">
              {contactItems.map((item) => (
                <li key={item.label} className="flex items-start gap-2.5 text-sm text-zinc-300">
                  <span className="material-symbols-outlined text-[18px] text-[#ff6b72] shrink-0 mt-0.5">
                    {item.icon}
                  </span>
                  {item.href ? (
                    <a
                      href={item.href}
                      className="text-zinc-200 hover:text-white transition-colors no-underline break-words"
                    >
                      {item.label}
                    </a>
                  ) : (
                    <span className="break-words">{item.label}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* Bottom bar — extra right padding on desktop so floating support pill never overlaps */}
        <div className="border-t border-zinc-800 pt-6 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 text-xs text-zinc-400 lg:pr-28">
          <span>
            © {currentYear} {brand} Việt Nam. Bảo lưu mọi quyền.
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {["VISA", "MasterCard", "ATM", "ZaloPay", "MoMo", "COD"].map((method) => (
              <span
                key={method}
                className="bg-zinc-800/90 border border-zinc-700/80 text-zinc-200 px-2.5 py-1 rounded-md text-[11px] font-bold tracking-wide"
              >
                {method}
              </span>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}

export default Footer;

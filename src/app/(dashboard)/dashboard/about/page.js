"use client";

import { APP_CONFIG, GITHUB_CONFIG } from "@/shared/constants/config";
import {
  WHATSAPP_PATH,
  TELEGRAM_PATH,
  INSTAGRAM_PATH,
  GITHUB_PATH,
} from "./brandIcons";

// About — the flagship showcase page of 9Router Pro (replaces the old
// external "Docs & Help" sidebar link). Owner contacts, issue-reporting
// paths, donate, star/fork, and thanks. Semantic tokens only, so the
// page follows dark/light mode; entrance motion is CSS-only and
// respects prefers-reduced-motion.

const LINKS = {
  whatsapp: "https://wa.me/6289505472234",
  telegram: "https://t.me/Gieneticc",
  instagram: "https://instagram.com/ayogiakbar",
  kryzenChannel: "https://whatsapp.com/channel/0029VbCtoYV8vd1MdaSmUg2l",
  saweria: "https://saweria.co/gienetic",
  website: "https://ayogiakbar.cv",
  repo: GITHUB_CONFIG.repoUrl,
  newIssue: `${GITHUB_CONFIG.repoUrl}/issues/new`,
  pulls: `${GITHUB_CONFIG.repoUrl}/pulls`,
};

function BrandGlyph({ path, className = "size-6" }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" className={className}>
      <path d={path} />
    </svg>
  );
}

// Staggered entrance: fade + rise, one step per section.
function Rise({ delay = 0, className = "", children }) {
  return (
    <div
      className={`about-rise ${className}`}
      style={{ animationDelay: `${delay}ms` }}
    >
      {children}
    </div>
  );
}

function SectionHeading({ icon, title, subtitle }) {
  return (
    <div className="flex items-start gap-3.5">
      <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-[14px] bg-gradient-to-br from-violet-600 via-fuchsia-600 to-pink-500 text-white shadow-md ring-1 ring-black/10 ring-inset dark:ring-white/15">
        <span aria-hidden="true" className="material-symbols-outlined text-[22px]">{icon}</span>
      </span>
      <div className="min-w-0">
        <h2 className="text-lg font-extrabold tracking-tight text-text-main">{title}</h2>
        {subtitle && (
          <p className="mt-0.5 text-sm leading-relaxed text-text-muted">{subtitle}</p>
        )}
      </div>
    </div>
  );
}

const REPORT_CARDS = [
  {
    icon: "bug_report",
    tileStyle: { backgroundImage: "linear-gradient(135deg, #7C3AED, #C026D3)" },
    title: "GitHub Issue",
    description:
      "Jalur resmi dan paling direkomendasikan. Issue kamu tercatat rapi, progresnya bisa dipantau, dan membantu pengguna lain yang mengalami hal yang sama.",
    actions: [{ label: "Buat Issue", href: LINKS.newIssue, primary: true }],
  },
  {
    glyph: TELEGRAM_PATH,
    tileStyle: { backgroundImage: "linear-gradient(135deg, #38BDF8, #2563EB)" },
    title: "Telegram Owner",
    description:
      "Butuh respons cepat atau mau diskusi langsung soal kendala yang kamu alami? Hubungi owner lewat Telegram.",
    actions: [{ label: "Chat Owner", href: LINKS.telegram, primary: true }],
  },
  {
    icon: "description",
    tileStyle: { backgroundImage: "linear-gradient(135deg, #34D399, #059669)" },
    title: "Kirim Perbaikan .md",
    description:
      "Punya usulan perbaikan? Tulis dalam file Markdown (.md) lalu kirim untuk dicek owner, atau ajukan langsung sebagai Pull Request.",
    actions: [
      { label: "Kirim via Telegram", href: LINKS.telegram },
      { label: "Pull Request", href: LINKS.pulls },
    ],
  },
];

const CONTACT_CARDS = [
  {
    glyph: WHATSAPP_PATH,
    tileStyle: { backgroundColor: "#25D366" },
    label: "WhatsApp Owner",
    subtitle: "Chat langsung dengan owner",
    href: LINKS.whatsapp,
  },
  {
    glyph: TELEGRAM_PATH,
    tileStyle: { backgroundColor: "#26A5E4" },
    label: "Telegram Owner",
    subtitle: "@Gieneticc",
    href: LINKS.telegram,
  },
  {
    glyph: INSTAGRAM_PATH,
    tileStyle: {
      backgroundImage:
        "linear-gradient(45deg, #feda75, #fa7e1e, #d62976, #962fbf, #4f5bd5)",
    },
    label: "Instagram",
    subtitle: "@ayogiakbar",
    href: LINKS.instagram,
  },
  {
    glyph: WHATSAPP_PATH,
    tileStyle: { backgroundColor: "#128C7E" },
    label: "Kryzen Team",
    subtitle: "Channel WhatsApp komunitas",
    href: LINKS.kryzenChannel,
  },
  {
    glyph: GITHUB_PATH,
    tileStyle: { backgroundColor: "#181717" },
    label: "GitHub",
    subtitle: "giienew/9router-pro",
    href: LINKS.repo,
  },
  {
    icon: "language",
    tileStyle: { backgroundImage: "linear-gradient(135deg, #7C3AED, #EC4899)" },
    label: "Website Pribadi",
    subtitle: "ayogiakbar.cv",
    href: LINKS.website,
  },
];

export default function AboutPage() {
  return (
    <div className="about-page mx-auto w-full max-w-5xl space-y-10">
      <style>{`
        @keyframes about-rise {
          from { opacity: 0; transform: translateY(14px); }
          to { opacity: 1; transform: translateY(0); }
        }
        .about-rise {
          animation: about-rise 0.55s cubic-bezier(0.22, 1, 0.36, 1) both;
        }
        @media (prefers-reduced-motion: reduce) {
          .about-rise { animation: none; }
          .about-page *, .about-page *::before, .about-page *::after {
            transition: none !important;
          }
        }
      `}</style>

      {/* Hero banner */}
      <Rise delay={0}>
        <section className="bg-surface overflow-hidden">
          <img
            src="/banner-about-v1.webp"
            alt="9Router Pro by Gienetic × Kryzen Team"
            width={1680}
            height={640}
            loading="eager"
            decoding="async"
            fetchPriority="high"
            className="block h-auto w-full"
          />
        </section>
      </Rise>

      {/* Thank-you */}
      <Rise delay={80}>
        <section className="bg-surface p-6 text-center sm:p-10">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-[11px] font-semibold tracking-wide text-text-main">
            <span aria-hidden="true" className="material-symbols-outlined text-[14px] text-primary">rocket_launch</span>
            v{APP_CONFIG.version} &middot; Mod Edition
          </span>
          <h1 className="mx-auto mt-4 max-w-2xl text-2xl font-extrabold tracking-tight text-text-main sm:text-3xl">
            Satu pintu untuk{" "}
            <span className="bg-gradient-to-r from-violet-600 via-fuchsia-600 to-pink-500 bg-clip-text text-transparent dark:from-violet-400 dark:via-fuchsia-400 dark:to-pink-400">
              semua model AI
            </span>
            , semua provider, dan semua API key kamu.
          </h1>
          <p className="mx-auto mt-3.5 max-w-2xl text-sm leading-relaxed text-text-muted sm:text-[15px]">
            Terima kasih telah mempercayakan{" "}
            <strong className="text-text-main">9Router Pro</strong> sebagai router AI
            kamu. Setiap laporan, saran, dan dukungan dari kamu ikut membangun
            9Router Pro menjadi lebih baik dari hari ke hari &mdash; proyek ini
            tumbuh bersama penggunanya.
          </p>
          <div className="mt-6 flex items-center justify-center gap-4">
            <span className="xmas-logo"><img
              src="/logo-pro-v4.png"
              alt="9Router Pro"
              width={72}
              height={72}
              loading="lazy"
              decoding="async"
              className="size-[72px] rounded-2xl object-cover ring-1 ring-black/10 dark:ring-white/15"
            /></span>
            <span aria-hidden="true" className="text-lg font-bold text-text-muted">&times;</span>
            <img
              src="/kryzen-team-logo.webp"
              alt="Kryzen Team"
              width={72}
              height={72}
              loading="lazy"
              decoding="async"
              className="size-[72px] rounded-full object-cover ring-1 ring-red-500/40"
            />
          </div>
          <p className="mt-4 text-[11px] font-semibold tracking-[0.18em] text-text-muted uppercase">
            by Gienetic &times; Kryzen Team
          </p>
        </section>
      </Rise>

      {/* Issue reporting */}
      <Rise delay={160}>
        <section className="space-y-5">
          <SectionHeading
            icon="bug_report"
            title="Lapor Issue &amp; Error"
            subtitle="Menemukan bug atau error? Laporkan lewat jalur yang paling nyaman buat kamu — setiap laporan membantu 9Router Pro jadi lebih stabil untuk semua orang."
          />
          <div className="grid gap-4 md:grid-cols-3">
            {REPORT_CARDS.map((card) => (
              <div key={card.title} className="bg-surface group flex flex-col p-6">
                <span
                  className="flex size-12 items-center justify-center rounded-2xl text-white shadow-md ring-1 ring-black/10 ring-inset transition-transform duration-200 group-hover:scale-110 dark:ring-white/15"
                  style={card.tileStyle}
                >
                  {card.glyph ? (
                    <BrandGlyph path={card.glyph} />
                  ) : (
                    <span aria-hidden="true" className="material-symbols-outlined text-[26px]">{card.icon}</span>
                  )}
                </span>
                <h3 className="mt-4 font-bold text-text-main">{card.title}</h3>
                <p className="mt-1.5 flex-1 text-sm leading-relaxed text-text-muted">
                  {card.description}
                </p>
                <div className="mt-5 flex flex-wrap gap-2">
                  {card.actions.map((action) => (
                    <a
                      key={action.label}
                      href={action.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={
                        action.primary
                          ? "bg-brand-500 inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full px-4 py-2.5 text-sm font-semibold whitespace-nowrap text-white transition hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                          : "bg-surface-2 inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full px-4 py-2.5 text-sm font-semibold whitespace-nowrap text-text-main transition hover:opacity-80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                      }
                    >
                      {action.label}
                      <span aria-hidden="true" className="material-symbols-outlined text-[16px]">open_in_new</span>
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      </Rise>

      {/* Contacts */}
      <Rise delay={240}>
        <section className="space-y-5">
          <SectionHeading
            icon="forum"
            title="Kontak &amp; Komunitas"
            subtitle="Terhubung langsung dengan owner dan komunitas 9Router Pro."
          />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {CONTACT_CARDS.map((card) => (
              <a
                key={card.label}
                href={card.href}
                target="_blank"
                rel="noopener noreferrer"
                className="bg-surface group flex items-center gap-3.5 p-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <span
                  className="flex size-12 shrink-0 items-center justify-center rounded-2xl text-white shadow-md ring-1 ring-black/10 ring-inset transition-transform duration-200 group-hover:scale-110 dark:ring-white/15"
                  style={card.tileStyle}
                >
                  {card.glyph ? (
                    <BrandGlyph path={card.glyph} />
                  ) : (
                    <span aria-hidden="true" className="material-symbols-outlined text-[26px]">{card.icon}</span>
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold text-text-main">
                    {card.label}
                  </span>
                  <span className="block truncate text-xs text-text-muted">
                    {card.subtitle}
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className="material-symbols-outlined shrink-0 text-[18px] text-text-subtle transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                >
                  open_in_new
                </span>
              </a>
            ))}
          </div>
        </section>
      </Rise>

      {/* Donate + Star/Fork */}
      <Rise delay={320}>
        <section className="grid gap-4 md:grid-cols-2">
          <div className="bg-surface group flex flex-col p-6 sm:p-7">
            <span
              className="flex size-12 items-center justify-center rounded-2xl text-white shadow-md ring-1 ring-black/10 ring-inset transition-transform duration-200 group-hover:scale-110 dark:ring-white/15"
              style={{ backgroundImage: "linear-gradient(135deg, #FFB300, #FF8A00)" }}
            >
              <span aria-hidden="true" className="material-symbols-outlined text-[26px]">coffee</span>
            </span>
            <h2 className="mt-4 text-lg font-extrabold tracking-tight text-text-main">
              Dukung Pengembangan
            </h2>
            <p className="mt-1.5 flex-1 text-sm leading-relaxed text-text-muted">
              9Router Pro gratis dan open source. Kalau router ini membantu pekerjaan
              kamu, dukungan lewat Saweria sangat berarti untuk menjaga update terus
              berjalan.
            </p>
            <a
              href={LINKS.saweria}
              target="_blank"
              rel="noopener noreferrer"
              className="bg-brand-500 mt-5 inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold text-white transition hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]">volunteer_activism</span>
              Donate via Saweria
            </a>
          </div>

          <div className="bg-surface overview-hero group relative flex flex-col overflow-hidden p-6 sm:p-7">
            <span
              aria-hidden="true"
              className="material-symbols-outlined pointer-events-none absolute -right-4 -bottom-6 text-[140px] leading-none text-white/10 select-none"
            >
              star
            </span>
            <span className="relative flex size-12 items-center justify-center rounded-2xl bg-white/15 text-white shadow-md ring-1 ring-white/25 ring-inset transition-transform duration-200 group-hover:scale-110">
              <BrandGlyph path={GITHUB_PATH} />
            </span>
            <h2 className="relative mt-4 text-lg font-extrabold tracking-tight text-white">
              Star &amp; Fork di GitHub
            </h2>
            <p className="relative mt-1.5 flex-1 text-sm leading-relaxed text-white/85">
              Beri star dan fork repo 9Router Pro di GitHub supaya makin banyak orang
              terbantu &mdash; dan 9Router Pro kamu makin terbaik.
            </p>
            <div className="relative mt-5 flex gap-2">
              <a
                href={LINKS.repo}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-bold text-violet-700 shadow-md transition hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <span aria-hidden="true" className="material-symbols-outlined fill-1 text-[18px]">star</span>
                Star
              </a>
              <a
                href={LINKS.repo}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full bg-white/20 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-white/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <span aria-hidden="true" className="material-symbols-outlined text-[18px]">fork_right</span>
                Fork
              </a>
            </div>
          </div>
        </section>
      </Rise>

      {/* Thanks */}
      <Rise delay={400}>
        <section className="bg-surface p-6 text-center sm:p-10">
          <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-gradient-to-br from-rose-500 to-pink-500 text-white shadow-md ring-1 ring-black/10 ring-inset dark:ring-white/15">
            <span aria-hidden="true" className="material-symbols-outlined fill-1 text-[26px]">favorite</span>
          </span>
          <h2 className="mt-4 text-xl font-extrabold tracking-tight text-text-main">
            Terima Kasih
          </h2>
          <p className="mx-auto mt-2.5 max-w-2xl text-sm leading-relaxed text-text-muted sm:text-[15px]">
            Segala puji bagi Allah SWT atas kemudahan dan kelancaran dalam membangun
            proyek ini.
          </p>
          <p className="mx-auto mt-2 max-w-2xl text-sm leading-relaxed text-text-muted sm:text-[15px]">
            Terima kasih untuk <strong className="text-text-main">Kryzen Team</strong>{" "}
            atas dukungan dan komunitasnya, serta untuk seluruh pengguna 9Router Pro
            yang telah percaya, memakai, dan ikut menyempurnakan router ini. Kalian
            semua adalah bagian dari perjalanan 9Router Pro.
          </p>
        </section>
      </Rise>

      <Rise delay={480}>
        <p className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 pb-2 text-center text-xs text-text-muted">
          9Router Pro &middot; Mod Edition &middot; dibuat dengan
          <span aria-hidden="true" className="material-symbols-outlined fill-1 text-[14px] text-rose-500">
            favorite
          </span>
          oleh Gienetic
        </p>
      </Rise>
    </div>
  );
}

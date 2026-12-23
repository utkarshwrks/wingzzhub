import {
  ArrowRight,
  ArrowUpRight,
  BookOpenText,
  BriefcaseBusiness,
  Building2,
  CalendarClock,
  FileText,
  Globe,
  GraduationCap,
  MapPin,
  MessageCircle,
  Mic,
  Phone,
  Quote,
  Sparkles,
  Star,
  Trophy,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";

import { displayItalic } from "@/app/fonts-accent";
import { HeroBackdrop, SunLine, WingArt, WingMark } from "@/components/brand/art";
import { Logo } from "@/components/shell/logo";
import { ThemeToggle } from "@/components/shell/theme-toggle";
import { buttonVariants } from "@/components/ui/button";
import type { LandingContent, LandingFeature, LandingPhoto } from "@/content/landing";
import { cn } from "@/lib/utils";

const COURSE_ICON: Record<string, LucideIcon> = {
  "spoken-english": MessageCircle,
  communication: Mic,
  "verbal-ability": BookOpenText,
  "campus-placement": BriefcaseBusiness,
  "ielts-preparation": Globe,
};

const FEATURE_ICON: Record<LandingFeature["key"], LucideIcon> = {
  lessons: GraduationCap,
  quizzes: Trophy,
  counselling: CalendarClock,
  reviews: FileText,
  companies: Building2,
  ai_practice: Sparkles,
};

const SECTION = "mx-auto w-full max-w-6xl px-5 sm:px-8";
const EXTERNAL = { target: "_blank", rel: "noopener noreferrer" } as const;
const ITALIC = "font-(family-name:--font-fraunces-italic) font-medium italic";

function SectionHeading({
  id,
  title,
  lead,
  className,
}: {
  id: string;
  title: string;
  lead?: string;
  className?: string;
}) {
  return (
    <div className={cn("max-w-2xl", className)}>
      <SunLine />
      <h2 id={id} className="font-display mt-4 text-3xl font-semibold sm:text-4xl">
        {title}
      </h2>
      {lead ? <p className="text-muted mt-3 text-lg text-pretty">{lead}</p> : null}
    </div>
  );
}

function Actions({ className }: { className?: string }) {
  return (
    <div className={cn("flex flex-col gap-3 sm:flex-row sm:items-center", className)}>
      <Link href="/login" className={buttonVariants({ variant: "accent", size: "lg" })}>
        Sign in
        <ArrowRight aria-hidden="true" />
      </Link>
      <Link href="/signup" className={buttonVariants({ variant: "secondary", size: "lg" })}>
        Create a free account
      </Link>
    </div>
  );
}

/**
 * A photograph from `content`. A plain image element on purpose: the files
 * are already small and exactly sized, so the image component and its
 * resizing service would only add script to a page that has none of its own.
 * Width and height are always set, so nothing moves when it arrives.
 */
function Photo({
  photo,
  className,
  eager = false,
}: {
  photo: LandingPhoto;
  className?: string;
  /** Only for the one picture at the top of the page. */
  eager?: boolean;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- see the note above
    <img
      src={photo.src}
      alt={photo.alt}
      width={photo.width}
      height={photo.height}
      loading={eager ? "eager" : "lazy"}
      fetchPriority={eager ? "high" : undefined}
      decoding="async"
      className={className}
    />
  );
}

/**
 * The public front page, for visitors who are not signed in.
 *
 * Rendered on the server from `content` alone: no API call, no data about
 * anyone, and it reads the same with scripts switched off. The academy's own
 * material (method, founder, photographs, placed students, feedback, figures,
 * contact) appears only where it has been filled in.
 */
export function LandingPage({ content, year }: { content: LandingContent; year: number }) {
  const { hero, courses, inside, steps, closing, academy, method, founder } = content;
  const { room, placements, feedback, stats, contact } = content;
  const hasFounder = Boolean(founder.name?.trim());
  const hasContact = Boolean(contact.phone || contact.whatsapp || contact.email || contact.address);
  const showRating = Boolean(feedback.rating && feedback.responses);

  const onPage = [
    ["#courses", "Courses"],
    ["#inside", "What is inside"],
    ...(method ? [["#academy", "The academy"]] : []),
    ...(hasFounder ? [["#founder", "Founder"]] : []),
  ] as [string, string][];

  return (
    <div className={cn("flex min-h-dvh flex-col", displayItalic.variable)}>
      <a
        href="#main"
        className="focus:bg-primary focus:text-on-primary sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-full focus:px-4 focus:py-2"
      >
        Skip to content
      </a>

      <header className={cn(SECTION, "flex h-16 items-center justify-between gap-3 sm:h-20")}>
        <Logo />
        <nav aria-label="On this page" className="hidden items-center gap-1 lg:flex">
          {onPage.map(([href, label]) => (
            <a
              key={href}
              href={href}
              className="text-muted hover:text-text hover:bg-surface-2 inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold"
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-1">
          <ThemeToggle />
          <Link
            href="/login"
            className={cn(buttonVariants({ variant: "primary", size: "sm" }), "h-11 px-5")}
          >
            Sign in
          </Link>
        </div>
      </header>

      <main id="main" className="flex-1">
        {/* Hero */}
        <section
          aria-labelledby="hero-title"
          className={cn(
            SECTION,
            "grid grid-cols-1 items-center gap-x-10 gap-y-10 pt-6 pb-16 sm:pt-10 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:pt-10 lg:pb-24",
          )}
        >
          <div className="motion-safe:animate-rise">
            <p className="eyebrow text-accent flex items-center gap-2">
              <WingMark className="size-5" />
              {hero.eyebrow}
            </p>
            <h1
              id="hero-title"
              className="mt-4 text-[2.5rem] leading-[1.05] font-semibold sm:text-6xl xl:text-[4.25rem] xl:leading-[1.03]"
            >
              {hero.headline[0]}{" "}
              <span className={cn("text-accent block", ITALIC)}>{hero.headline[1]}</span>
            </h1>
            <p className="text-muted mt-6 max-w-xl text-lg text-pretty sm:text-xl sm:leading-8">
              {hero.lead}
            </p>
            <Actions className="mt-8" />
            <p className="text-muted mt-5 text-sm">
              Already enrolled by the academy? Sign in with the details you were given.
            </p>
          </div>

          <div className="relative mx-auto w-full max-w-md lg:max-w-none">
            <HeroBackdrop />
            {founder.heroPhoto ? (
              <figure className="absolute right-0 bottom-0 w-[61%]">
                <Photo
                  photo={founder.heroPhoto}
                  eager
                  className="border-surface shadow-lift bg-surface-2 aspect-[506/730] h-auto w-full rounded-t-[11rem] rounded-b-[2rem] border-4 object-cover"
                />
                {hasFounder ? (
                  <figcaption className="bg-surface border-border shadow-lift absolute -bottom-5 left-1/2 w-max max-w-[115%] -translate-x-1/2 rounded-2xl border px-4 py-2 text-center">
                    <span className="font-display block text-lg leading-tight font-semibold">
                      {founder.name}
                    </span>
                    {founder.role ? (
                      <span className="text-muted block text-xs font-semibold">{founder.role}</span>
                    ) : null}
                  </figcaption>
                ) : null}
              </figure>
            ) : null}
            {/* Labels for the flight path, placed over the drawing. */}
            <ul aria-hidden="true" className="text-text text-xs font-bold sm:text-sm">
              <li className="bg-surface border-border shadow-card absolute top-[75%] left-[17%] rounded-full border px-3 py-1">
                {hero.waypoints[0]}
              </li>
              <li className="bg-surface border-border shadow-card absolute top-[43.5%] left-[24%] rounded-full border px-3 py-1">
                {hero.waypoints[1]}
              </li>
              <li className="bg-primary text-on-primary shadow-card absolute top-[13%] left-[2%] rounded-full px-3 py-1">
                {hero.waypoints[2]}
              </li>
            </ul>
          </div>
        </section>

        {/* Figures: shown only when the academy has published some. */}
        {stats.length > 0 ? (
          <section aria-label={`${academy.name} in numbers`} className={cn(SECTION, "pb-16")}>
            <dl className="border-border bg-surface shadow-card grid grid-cols-2 gap-x-6 gap-y-8 rounded-2xl border p-6 sm:p-8 lg:grid-cols-4">
              {stats.map((stat) => (
                <div key={stat.label} className="flex flex-col-reverse gap-1">
                  <dt className="text-muted text-sm">{stat.label}</dt>
                  <dd className="font-display text-4xl font-semibold">{stat.value}</dd>
                </div>
              ))}
            </dl>
          </section>
        ) : null}

        {/* Courses */}
        <section
          id="courses"
          aria-labelledby="courses-title"
          className="border-border bg-surface/70 scroll-mt-6 border-y py-16 sm:py-24"
        >
          <div className={SECTION}>
            <SectionHeading id="courses-title" title={courses.title} lead={courses.lead} />
            <ul className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-6">
              {courses.items.map((course, index) => {
                const Icon = COURSE_ICON[course.slug] ?? GraduationCap;
                return (
                  <li
                    key={course.slug}
                    className={cn(
                      "border-border bg-surface shadow-card flex flex-col rounded-2xl border p-6",
                      // Three across, then two wider cards: five never leaves a hole.
                      index < 3 ? "lg:col-span-2" : "lg:col-span-3",
                      index === 4 && "sm:col-span-2",
                    )}
                  >
                    <div className="flex items-center gap-3">
                      <span className="bg-accent-soft text-on-accent-soft flex size-11 shrink-0 items-center justify-center rounded-full">
                        <Icon className="size-5" aria-hidden="true" />
                      </span>
                      <h3 className="font-display text-xl font-semibold">{course.name}</h3>
                    </div>
                    <p className="mt-4 text-pretty">{course.builds}</p>
                    <ul
                      aria-label={`Topics in ${course.name}`}
                      className="mt-5 flex flex-wrap gap-1.5 pt-1"
                    >
                      {course.topics.map((topic) => (
                        <li
                          key={topic}
                          className="bg-surface-2 text-muted rounded-full px-2.5 py-1 text-xs font-semibold"
                        >
                          {topic}
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
            <p className="text-muted mt-6 text-sm">{courses.note}</p>
          </div>
        </section>

        {/* What is inside, and how it works */}
        <section
          id="inside"
          aria-labelledby="inside-title"
          className={cn(SECTION, "scroll-mt-6 py-16 sm:py-24")}
        >
          <SectionHeading id="inside-title" title={inside.title} lead={inside.lead} />
          <ul className="mt-10 grid grid-cols-1 gap-x-10 gap-y-9 sm:grid-cols-2 lg:grid-cols-3">
            {inside.items.map((item) => {
              const Icon = FEATURE_ICON[item.key];
              return (
                <li key={item.key} className="flex gap-4">
                  <span className="border-border bg-surface text-data shadow-card flex size-12 shrink-0 items-center justify-center rounded-2xl border">
                    <Icon className="size-5.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-lg leading-snug font-bold">{item.title}</h3>
                    <p className="text-muted mt-1.5 text-pretty">{item.body}</p>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="border-border mt-16 border-t pt-12">
            <h2 className="font-display text-2xl font-semibold sm:text-3xl">{steps.title}</h2>
            <ol className="mt-8 grid grid-cols-1 gap-8 md:grid-cols-3">
              {steps.items.map((step, index) => (
                <li key={step.title} className="flex gap-4 md:flex-col md:gap-3">
                  <span
                    aria-hidden="true"
                    className="font-display text-on-accent-soft border-accent/30 bg-accent-soft flex size-11 shrink-0 items-center justify-center rounded-full border text-lg font-semibold"
                  >
                    {index + 1}
                  </span>
                  <div>
                    <h3 className="text-lg font-bold">{step.title}</h3>
                    <p className="text-muted mt-1 text-pretty">{step.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* The academy behind the platform: its method, in its own words. */}
        {method ? (
          <section
            id="academy"
            aria-labelledby="academy-title"
            className="bg-ink text-on-ink relative scroll-mt-6 overflow-hidden py-16 sm:py-24"
          >
            <WingArt
              plain
              className="pointer-events-none absolute -right-24 -bottom-28 w-[32rem] max-w-none opacity-20 lg:opacity-25"
            />
            <div
              className={cn(
                SECTION,
                "relative grid grid-cols-1 gap-12 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:gap-16",
              )}
            >
              <div>
                <p className="eyebrow text-sun-1">{academy.name}</p>
                <h2
                  id="academy-title"
                  className="font-display mt-4 text-3xl font-semibold text-balance sm:text-5xl sm:leading-[1.08]"
                >
                  {method.title}
                </h2>
                <div className="mt-6 flex max-w-xl flex-col gap-4 text-lg leading-8 text-pretty opacity-90">
                  {method.paragraphs.map((paragraph) => (
                    <p key={paragraph}>{paragraph}</p>
                  ))}
                </div>
                {academy.site ? (
                  <p className="mt-8">
                    <a
                      href={academy.site}
                      {...EXTERNAL}
                      className="border-on-ink/40 hover:bg-on-ink/10 inline-flex min-h-12 items-center gap-2 rounded-full border px-6 font-semibold transition-colors"
                    >
                      Visit {academy.name}
                      <ArrowUpRight className="size-4.5" aria-hidden="true" />
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                    {academy.siteNote ? (
                      <span className="mt-3 block text-sm opacity-75">{academy.siteNote}</span>
                    ) : null}
                  </p>
                ) : null}
              </div>

              <ol className="grid grid-cols-1 gap-3 self-center sm:grid-cols-2">
                {method.principles.map((principle, index) => (
                  <li
                    key={principle}
                    className="border-on-ink/15 bg-on-ink/6 flex flex-col gap-3 rounded-2xl border p-5"
                  >
                    <span
                      aria-hidden="true"
                      className="font-display text-sun-1 text-2xl font-semibold"
                    >
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span className="text-lg leading-snug font-semibold">{principle}</span>
                  </li>
                ))}
              </ol>
            </div>
          </section>
        ) : null}

        {/* The founder */}
        {hasFounder ? (
          <section
            id="founder"
            aria-labelledby="founder-title"
            className={cn(
              SECTION,
              "grid scroll-mt-6 grid-cols-1 items-center gap-10 py-16 sm:py-24 md:grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)] lg:gap-20",
            )}
          >
            {founder.photo ? (
              <div className="relative mx-auto w-full max-w-sm md:max-w-none">
                <span
                  aria-hidden="true"
                  className="bg-sunrise absolute -top-3 -left-3 h-full w-full rounded-[2rem] opacity-90"
                />
                <Photo
                  photo={founder.photo}
                  className="border-surface shadow-lift bg-surface-2 relative h-auto w-full rounded-[2rem] border-4 object-cover"
                />
              </div>
            ) : null}
            <div>
              <p className="eyebrow text-accent">The founder</p>
              <h2
                id="founder-title"
                className="font-display mt-3 text-4xl font-semibold sm:text-5xl"
              >
                {founder.name}
              </h2>
              {founder.role ? (
                <p className="text-muted mt-2 text-lg font-semibold">{founder.role}</p>
              ) : null}
              {founder.motto ? (
                <p className={cn("text-accent mt-6 text-3xl sm:text-4xl", ITALIC)}>
                  {founder.motto}
                </p>
              ) : null}
              {founder.about ? (
                <p className="mt-5 max-w-xl text-lg leading-8 text-pretty">{founder.about}</p>
              ) : null}
              {founder.credentials?.length ? (
                <ul className="border-border mt-7 flex max-w-xl flex-col border-t">
                  {founder.credentials.map((item) => (
                    <li
                      key={item.label}
                      className="border-border flex flex-wrap items-baseline gap-x-3 border-b py-3"
                    >
                      <span className="font-bold">{item.label}</span>
                      {item.detail ? <span className="text-muted">{item.detail}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              {founder.focus?.length ? (
                <ul aria-label="What she coaches" className="mt-5 flex flex-wrap gap-2">
                  {founder.focus.map((item) => (
                    <li
                      key={item}
                      className="bg-accent-soft text-on-accent-soft rounded-full px-3 py-1 text-sm font-semibold"
                    >
                      {item}
                    </li>
                  ))}
                </ul>
              ) : null}
              {founder.instagram ? (
                <p className="mt-6">
                  <a
                    href={founder.instagram}
                    {...EXTERNAL}
                    className="text-accent decoration-accent/40 hover:decoration-accent inline-flex min-h-11 items-center gap-1.5 font-semibold underline underline-offset-4"
                  >
                    {founder.name} on Instagram
                    <ArrowUpRight className="size-4" aria-hidden="true" />
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                </p>
              ) : null}
            </div>
          </section>
        ) : null}

        {/* In the room */}
        {room.photos.length > 0 ? (
          <section aria-labelledby="room-title" className={cn(SECTION, "pb-16 sm:pb-24")}>
            <SectionHeading id="room-title" title={room.title} lead={room.lead} />
            <ul className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-3">
              {room.photos.map((photo) => (
                <li key={photo.src}>
                  <figure>
                    <Photo
                      photo={photo}
                      className="border-border bg-surface-2 aspect-[4/3] h-auto w-full rounded-2xl border object-cover"
                    />
                    {photo.caption ? (
                      <figcaption className="text-muted mt-2.5 text-sm font-semibold">
                        {photo.caption}
                      </figcaption>
                    ) : null}
                  </figure>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {/* Placed students and what students say */}
        {placements.items.length > 0 || feedback.items.length > 0 ? (
          <div className="border-border bg-surface/70 border-y py-16 sm:py-24">
            {placements.items.length > 0 ? (
              <section aria-labelledby="placed-title" className={SECTION}>
                <SectionHeading id="placed-title" title={placements.title} lead={placements.lead} />
                <ul className="mt-10 grid grid-cols-1 gap-x-8 sm:grid-cols-2 lg:grid-cols-4">
                  {placements.items.map((item, index) => (
                    <li
                      // The academy lists some names more than once, with different companies.
                      key={`${item.name}-${item.companies}-${index}`}
                      className="border-border flex flex-col border-b py-3.5"
                    >
                      <span className="font-bold">{item.name}</span>
                      <span className="text-muted text-sm">{item.companies}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {feedback.items.length > 0 ? (
              <section
                aria-labelledby="feedback-title"
                className={cn(SECTION, placements.items.length > 0 && "mt-16 sm:mt-24")}
              >
                <div className="flex flex-wrap items-end justify-between gap-6">
                  <SectionHeading id="feedback-title" title={feedback.title} />
                  {showRating ? (
                    <p className="flex items-center gap-3">
                      <span className="font-display text-5xl font-semibold">{feedback.rating}</span>
                      <span className="flex flex-col gap-0.5">
                        <span aria-hidden="true" className="text-sun-2 flex gap-0.5">
                          {[0, 1, 2, 3, 4].map((i) => (
                            <Star key={i} className="size-4 fill-current" />
                          ))}
                        </span>
                        <span className="text-muted text-sm font-semibold">
                          from {feedback.responses} responses
                        </span>
                      </span>
                    </p>
                  ) : null}
                </div>
                {/* Columns that pack by height: a one-line answer sits as a
                    short card of its own, with its words set large, and never
                    as a tall card that is mostly empty. */}
                <ul className="mt-10 gap-4 lg:columns-2 xl:columns-3">
                  {feedback.items.map((item) => (
                    <li
                      key={`${item.name}-${item.quote.slice(0, 24)}`}
                      className="mb-4 break-inside-avoid"
                    >
                      <figure className="border-border bg-surface shadow-card flex flex-col rounded-2xl border p-6">
                        <Quote className="text-sun-2 size-6" aria-hidden="true" />
                        <blockquote
                          className={cn(
                            "mt-3 text-pretty",
                            item.quote.length < 60 && "font-display text-2xl leading-snug",
                          )}
                        >
                          <p>{item.quote}</p>
                        </blockquote>
                        <figcaption className="border-border mt-5 border-t pt-4">
                          <span className="block font-bold">{item.name}</span>
                          {item.program || item.placed ? (
                            <span className="text-muted block text-sm">
                              {[item.program, item.placed].filter(Boolean).join(" · ")}
                            </span>
                          ) : null}
                        </figcaption>
                      </figure>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        ) : null}

        {/* Closing */}
        <section aria-labelledby="closing-title" className={cn(SECTION, "py-16 sm:py-24")}>
          <div className="border-border bg-surface shadow-card relative overflow-hidden rounded-[2rem] border px-6 py-12 sm:px-12 sm:py-16">
            <span aria-hidden="true" className="bg-sunrise absolute inset-x-0 top-0 h-1.5" />
            <WingArt
              plain
              className="pointer-events-none absolute -right-6 -bottom-20 hidden w-80 md:block lg:w-96"
            />
            <div className="relative max-w-xl">
              {closing.eyebrow ? <p className="eyebrow text-accent">{closing.eyebrow}</p> : null}
              <h2
                id="closing-title"
                className="font-display mt-3 text-4xl font-semibold sm:text-5xl"
              >
                {closing.title}
              </h2>
              <p className="text-muted mt-4 text-lg text-pretty">{closing.body}</p>
              <Actions className="mt-8" />
            </div>
          </div>
        </section>
      </main>

      <footer className="border-border border-t">
        <div
          className={cn(
            SECTION,
            "grid grid-cols-1 gap-10 py-12 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.3fr)_minmax(0,0.8fr)]",
          )}
        >
          <div className="max-w-sm">
            <Logo />
            <p className="text-muted mt-3 text-sm">
              The students&apos; learning platform of {academy.name}.
            </p>
            {academy.tagline ? (
              <p className="font-display mt-4 text-lg font-semibold">{academy.tagline}</p>
            ) : null}
          </div>

          {hasContact ? (
            <address className="flex flex-col gap-1 text-sm not-italic">
              <span className="eyebrow text-muted mb-1">Contact</span>
              {contact.phone ? (
                <a
                  href={`tel:${contact.phone.replace(/[^+\d]/g, "")}`}
                  className="hover:text-accent inline-flex min-h-11 items-center gap-2.5 self-start font-semibold underline-offset-4 hover:underline"
                >
                  <Phone className="text-muted size-4 shrink-0" aria-hidden="true" />
                  {contact.phone}
                </a>
              ) : null}
              {contact.whatsapp ? (
                <a
                  href={contact.whatsapp}
                  {...EXTERNAL}
                  className="hover:text-accent inline-flex min-h-11 items-center gap-2.5 self-start font-semibold underline-offset-4 hover:underline"
                >
                  <MessageCircle className="text-muted size-4 shrink-0" aria-hidden="true" />
                  Message on WhatsApp
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              ) : null}
              {contact.email ? (
                <a
                  href={`mailto:${contact.email}`}
                  className="hover:text-accent inline-flex min-h-11 items-center self-start font-semibold underline-offset-4 hover:underline"
                >
                  {contact.email}
                </a>
              ) : null}
              {contact.address ? (
                <span className="text-muted mt-1 flex max-w-xs gap-2.5">
                  <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  {contact.address}
                </span>
              ) : null}
            </address>
          ) : null}

          <nav aria-label="Account" className="flex flex-col gap-1 text-sm font-semibold">
            <span className="eyebrow text-muted mb-1">WINGZHub</span>
            <Link
              href="/login"
              className="hover:text-accent inline-flex min-h-11 items-center self-start underline-offset-4 hover:underline"
            >
              Sign in
            </Link>
            <Link
              href="/signup"
              className="hover:text-accent inline-flex min-h-11 items-center self-start underline-offset-4 hover:underline"
            >
              Create a free account
            </Link>
            {academy.site ? (
              <a
                href={academy.site}
                {...EXTERNAL}
                className="hover:text-accent inline-flex min-h-11 items-center gap-1.5 self-start underline-offset-4 hover:underline"
              >
                Visit {academy.name}
                <ArrowUpRight className="size-4" aria-hidden="true" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            ) : null}
          </nav>
        </div>
        <div className={cn(SECTION, "text-muted border-border border-t py-6 text-sm")}>
          © {year} {academy.name}. All rights reserved.
        </div>
      </footer>
    </div>
  );
}

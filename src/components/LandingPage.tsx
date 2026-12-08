import { ArrowRight, BookOpen, CheckSquare, Lock, Sparkles } from 'lucide-react';

interface LandingPageProps {
  onNavigateLogin: () => void;
  onNavigateSignup: () => void;
}

export function LandingPage({ onNavigateLogin, onNavigateSignup }: LandingPageProps) {
  return (
    <div className="min-h-screen bg-[#F5F3EB] text-[#181C19]">
      {/* Top Bar: 3-zone contract */}
      <header className="border-b border-[#DCD8CA] bg-[#F5F3EB]">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8 px-6 py-4">
          <span className="font-serif text-xl font-semibold tracking-tight text-[#181C19] whitespace-nowrap shrink-0">
            PingMate
          </span>

          <nav aria-label="Landing navigation" className="hidden items-center gap-7 text-sm font-medium text-[#484F49] md:flex">
            <a href="#capabilities" className="whitespace-nowrap shrink-0 hover:text-[#181C19]">
              Capabilities
            </a>
            <a href="#workflow" className="whitespace-nowrap shrink-0 hover:text-[#181C19]">
              Workflow
            </a>
            <a href="#privacy" className="whitespace-nowrap shrink-0 hover:text-[#181C19]">
              Privacy
            </a>
            <button
              type="button"
              onClick={onNavigateLogin}
              className="whitespace-nowrap shrink-0 text-[#181C19] hover:underline underline-offset-4"
            >
              Sign in
            </button>
          </nav>

          <button
            type="button"
            onClick={onNavigateSignup}
            className="rounded-lg bg-[#F36F61] px-4 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#E25B4D] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#181C19]"
          >
            Create Student Account
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-14 sm:py-20 space-y-24">
        {/* Hero */}
        <section className="grid grid-cols-1 items-center gap-12 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-7">
            <p className="text-sm font-medium text-[#5D7559]">
              PingMate — Never miss what matters
            </p>
            <h1
              className="font-serif font-medium tracking-tight text-[#181C19]"
              style={{ fontSize: 'clamp(2.25rem, 4.2vw, 3.6rem)', lineHeight: 1.12 }}
            >
              Turn scattered college notices into calm, clear action
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-[#484F49] sm:text-lg">
              Built exclusively for individual students. Upload your PDF circulars, notice photos,
              marksheets, or pasted announcements—PingMate extracts verified dates, organizes your
              tasks, tracks your academic progress, and keeps every record private to you.
            </p>

            <div className="flex flex-wrap items-center gap-4 pt-2">
              <button
                type="button"
                onClick={onNavigateSignup}
                className="inline-flex items-center gap-2 rounded-lg bg-[#F36F61] px-6 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-[#E25B4D] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#181C19]"
              >
                <span>Start as a Student</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={onNavigateLogin}
                className="rounded-lg border border-[#879B83] bg-[#FCFBF7] px-6 py-3.5 text-sm font-medium text-[#181C19] transition-colors hover:bg-[#E5EBE3]"
              >
                Sign in to Your Workspace
              </button>
            </div>
          </div>

          <div className="lg:col-span-5">
            <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 sm:p-8 space-y-5">
              <div className="border-b border-[#E7E3D7] pb-4">
                <p className="text-xs font-medium text-[#5D7559]">How PingMate works</p>
                <h2 className="mt-1 font-serif text-2xl font-medium text-[#181C19]">
                  One private workspace for everything academic
                </h2>
              </div>

              <div className="space-y-4 text-sm text-[#353B36]">
                <div className="flex items-start gap-3">
                  <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[#F36F61]" aria-hidden="true" />
                  <div>
                    <p className="font-medium text-[#181C19]">Notice Intelligence</p>
                    <p className="mt-0.5 text-[#484F49]">
                      Separates stated document facts from AI interpretations and never invents a deadline.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <CheckSquare className="mt-0.5 h-4 w-4 shrink-0 text-[#5D7559]" aria-hidden="true" />
                  <div>
                    <p className="font-medium text-[#181C19]">Acknowledgement vs. Completion</p>
                    <p className="mt-0.5 text-[#484F49]">
                      Confirm you read a circular without falsely marking your coursework task done.
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <BookOpen className="mt-0.5 h-4 w-4 shrink-0 text-[#5D7559]" aria-hidden="true" />
                  <div>
                    <p className="font-medium text-[#181C19]">Progress & Mate Companion</p>
                    <p className="mt-0.5 text-[#484F49]">
                      Upload marksheets or enter grades to track semester trends and ask Mate grounded questions.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities */}
        <section id="capabilities" className="space-y-8 border-t border-[#DCD8CA] pt-14">
          <div className="max-w-2xl space-y-2">
            <h2 className="font-serif text-3xl font-medium text-[#181C19]">
              Designed for focus, not institutional clutter
            </h2>
            <p className="text-sm leading-relaxed text-[#484F49]">
              No admin portals, no public feeds, and no noise—only the tools an individual student
              needs to stay ahead of coursework and exams.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
            <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 space-y-2">
              <p className="text-xs font-medium text-[#5D7559]">01. Upload & Verify</p>
              <h3 className="font-serif text-xl font-medium text-[#181C19]">
                PDFs, photos, and text notices
              </h3>
              <p className="text-sm leading-relaxed text-[#484F49]">
                Review extracted titles, instructions, and dates side by side with your original
                document and edit anything before saving.
              </p>
            </div>

            <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 space-y-2">
              <p className="text-xs font-medium text-[#5D7559]">02. Organize & Act</p>
              <h3 className="font-serif text-xl font-medium text-[#181C19]">
                Unified task & deadline planner
              </h3>
              <p className="text-sm leading-relaxed text-[#484F49]">
                Convert verified notice requirements into tasks or add personal study reminders
                organized across today, upcoming, and overdue views.
              </p>
            </div>

            <div className="rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 space-y-2">
              <p className="text-xs font-medium text-[#5D7559]">03. Reflect & Improve</p>
              <h3 className="font-serif text-xl font-medium text-[#181C19]">
                Semester trends & Mate AI
              </h3>
              <p className="text-sm leading-relaxed text-[#484F49]">
                Track GPA progression, spot subjects that need attention, and ask Mate questions
                grounded strictly in your own saved records.
              </p>
            </div>
          </div>
        </section>

        {/* Workflow */}
        <section id="workflow" className="grid grid-cols-1 gap-8 border-t border-[#DCD8CA] pt-14 md:grid-cols-2">
          <div className="space-y-3">
            <h2 className="font-serif text-3xl font-medium text-[#181C19]">
              Built around student verification
            </h2>
            <p className="text-sm leading-relaxed text-[#484F49]">
              AI should clarify academic documents without silently inventing deadlines or grades.
              Every extraction clearly marks stated facts, interpretations, and missing fields for
              your review.
            </p>
          </div>
          <ol className="space-y-4 rounded-xl border border-[#DCD8CA] bg-[#FCFBF7] p-6 text-sm text-[#353B36]">
            <li>1. Create your private student account and personalize your semester profile.</li>
            <li>2. Upload a notice PDF, image, or text—or upload a marksheet for grade parsing.</li>
            <li>3. Review, edit, and save verified records privately to your workspace.</li>
            <li>4. Manage tasks, acknowledge notices, and consult Mate whenever you need clarity.</li>
          </ol>
        </section>

        {/* Privacy */}
        <section
          id="privacy"
          className="rounded-xl border border-[#C8D4C5] bg-[#E5EBE3]/55 p-8 sm:p-10"
        >
          <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="max-w-2xl space-y-2">
              <div className="flex items-center gap-2 text-xs font-medium text-[#2F452D]">
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Private by architecture</span>
              </div>
              <h2 className="font-serif text-2xl font-medium text-[#181C19]">
                Every upload stays strictly yours
              </h2>
              <p className="text-sm leading-relaxed text-[#353B36]">
                Notices, marksheets, tasks, and Mate conversations are scoped exclusively to your
                authenticated student account. There are no shared notice repositories, no public
                feeds, and no teacher or administrator access.
              </p>
            </div>

            <button
              type="button"
              onClick={onNavigateSignup}
              className="shrink-0 rounded-lg bg-[#F36F61] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#E25B4D]"
            >
              Get Started
            </button>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#DCD8CA] px-6 py-8">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 text-xs text-[#666D66]">
          <span>PingMate · Academic companion for individual students</span>
          <div className="flex items-center gap-5">
            <button type="button" onClick={onNavigateLogin} className="hover:text-[#181C19]">
              Student Login
            </button>
            <button type="button" onClick={onNavigateSignup} className="hover:text-[#181C19]">
              Sign Up
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}

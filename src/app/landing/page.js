"use client";
import { GITHUB_CONFIG } from "@/shared/constants/config";
import AnimatedBackground from "./components/AnimatedBackground";
import Navigation from "./components/Navigation";
import HeroSection from "./components/HeroSection";
import FlowAnimation from "./components/FlowAnimation";
import HowItWorks from "./components/HowItWorks";
import Features from "./components/Features";
import GetStarted from "./components/GetStarted";
import Footer from "./components/Footer";
import { GoogleAnalytics } from "@next/third-parties/google";

export default function LandingPage() {
  return (
    <div className="relative text-white font-sans overflow-x-hidden antialiased selection:bg-[#f97815] selection:text-[#181411]">
      <GoogleAnalytics gaId={"G-LC959F603F"} />
      <AnimatedBackground />

      <div className="relative z-10">
        <Navigation />
        
        <main>
          {/* Hero with Flow Animation */}
          <div className="relative">
          <HeroSection />
          <div className="hidden lg:flex justify-center pb-20">
            <FlowAnimation />
          </div>
        </div>
        
        <GetStarted />
        <HowItWorks />
        <Features />
        
        {/* CTA Section */}
        <section className="py-20 md:py-32 px-6 relative overflow-hidden">
          <div aria-hidden="true" className="absolute inset-0 bg-linear-to-t from-[#f97815]/5 to-transparent pointer-events-none"></div>
          <div className="max-w-4xl mx-auto text-center relative z-10">
            <h2 className="text-3xl sm:text-4xl md:text-5xl font-black mb-6 text-balance">Ready to Simplify Your AI Infrastructure?</h2>
            <p className="text-lg md:text-xl text-gray-400 mb-10 max-w-2xl mx-auto">
              Join developers who are streamlining their AI integrations with 9Router Pro. Open source and free to start.
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
              <a
                href="/dashboard"
                className="w-full sm:w-auto h-14 px-10 rounded-lg bg-[#f97815] hover:bg-[#e0650a] text-[#181411] text-lg font-bold transition-colors shadow-[0_8px_24px_rgba(0,0,0,0.35)] inline-flex items-center justify-center"
              >
                Start Free
              </a>
              <a
                href={`${GITHUB_CONFIG.repoUrl}#readme`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full sm:w-auto h-14 px-10 rounded-lg border border-[#3a2f27] hover:bg-[#23180f] text-white text-lg font-bold transition-colors inline-flex items-center justify-center"
              >
                Read Documentation
              </a>
            </div>
          </div>
        </section>
        </main>
        
        <Footer />
      </div>
      
      {/* Global styles for keyframes */}
      <style jsx global>{`
        @keyframes float {
          0%, 100% { transform: translateY(0); }
          50% { transform: translateY(-10px); }
        }
        @keyframes dash {
          to { stroke-dashoffset: -20; }
        }
        a:focus-visible, button:focus-visible {
          outline: 2px solid #f97815;
          outline-offset: 2px;
        }
      `}</style>
    </div>
  );
}


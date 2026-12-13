"use client";

export default function AnimatedBackground() {
  return (
    <>
      {/* Decorative background: grid, soft gradient orbs, vignette */}
      <div aria-hidden="true" className="fixed inset-0 z-0 overflow-hidden pointer-events-none bg-[#181411]">
        {/* Grid pattern */}
        <div
          className="absolute inset-0 opacity-[0.05]"
          style={{
            backgroundImage: `linear-gradient(to right, #f97815 1px, transparent 1px), linear-gradient(to bottom, #f97815 1px, transparent 1px)`,
            backgroundSize: "50px 50px",
          }}
        />

        {/* Soft gradient orbs (smaller + lighter on phones for paint cost) */}
        <div className="absolute top-0 left-1/4 w-[420px] h-[420px] md:w-[700px] md:h-[700px] bg-[#f97815]/8 rounded-full blur-[100px] animate-blob" />
        <div
          className="absolute top-1/3 right-1/4 w-[380px] h-[380px] md:w-[600px] md:h-[600px] bg-purple-500/6 rounded-full blur-[100px] animate-blob"
          style={{ animationDelay: "2s", animationDuration: "22s" }}
        />
        <div
          className="absolute bottom-0 left-1/2 w-[400px] h-[400px] md:w-[650px] md:h-[650px] bg-blue-500/5 rounded-full blur-[100px] animate-blob"
          style={{ animationDelay: "4s", animationDuration: "25s" }}
        />

        {/* Vignette effect */}
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(circle at center, transparent 0%, rgba(24, 20, 17, 0.4) 100%)",
          }}
        />
      </div>

      <style jsx global>{`
        @keyframes blob {
          0%, 100% {
            transform: translate(0, 0) scale(1);
          }
          33% {
            transform: translate(30px, -50px) scale(1.1);
          }
          66% {
            transform: translate(-20px, 20px) scale(0.9);
          }
        }
        .animate-blob {
          animation: blob 20s ease-in-out infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .animate-blob {
            animation: none;
          }
        }
      `}</style>
    </>
  );
}

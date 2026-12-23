"use client";
import { GITHUB_CONFIG } from "@/shared/constants/config";

export default function Footer() {
  return (
    <footer className="border-t border-[#3a2f27] bg-[#120f0d] pt-16 pb-8 px-6">
      <div className="max-w-7xl mx-auto">
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-8 mb-16">
          {/* Brand */}
          <div className="col-span-2 lg:col-span-2">
            <div className="flex items-center gap-3 mb-6">
              <span className="xmas-logo"><img src="/logo-pro-v4.png" alt="" width={32} height={32} className="size-8 rounded" /></span>
              <span className="text-white text-lg font-bold">9Router Pro</span>
            </div>
            <p className="text-gray-400 text-sm max-w-xs mb-6">
              The unified endpoint for AI generation. Connect, route, and manage your AI providers with ease.
            </p>
            <div className="flex gap-4">
              <a className="text-gray-400 hover:text-white transition-colors rounded-lg p-1" href={GITHUB_CONFIG.repoUrl} target="_blank" rel="noopener noreferrer" aria-label="9Router Pro on GitHub">
                <span aria-hidden="true" className="material-symbols-outlined">code</span>
              </a>
            </div>
          </div>
          
          {/* Product */}
          <div className="flex flex-col gap-4">
            <h3 className="font-bold text-white">Product</h3>
            <a className="text-gray-400 hover:text-[#f97815] text-sm transition-colors" href="#features">Features</a>
            <a className="text-gray-400 hover:text-[#f97815] text-sm transition-colors" href="/dashboard">Dashboard</a>
            <a className="text-gray-400 hover:text-[#f97815] text-sm transition-colors" href={`${GITHUB_CONFIG.repoUrl}/releases`} target="_blank" rel="noopener noreferrer">Changelog</a>
          </div>
          
          {/* Resources */}
          <div className="flex flex-col gap-4">
            <h3 className="font-bold text-white">Resources</h3>
            <a className="text-gray-400 hover:text-[#f97815] text-sm transition-colors" href={`${GITHUB_CONFIG.repoUrl}#readme`} target="_blank" rel="noopener noreferrer">Documentation</a>
            <a className="text-gray-400 hover:text-[#f97815] text-sm transition-colors" href={GITHUB_CONFIG.repoUrl} target="_blank" rel="noopener noreferrer">GitHub</a>
            <a className="text-gray-400 hover:text-[#f97815] text-sm transition-colors" href="https://www.npmjs.com/package/9router-pro" target="_blank" rel="noopener noreferrer">NPM</a>
          </div>
          
          {/* Legal */}
          <div className="flex flex-col gap-4">
            <h3 className="font-bold text-white">Legal</h3>
            <a className="text-gray-400 hover:text-[#f97815] text-sm transition-colors" href={`${GITHUB_CONFIG.repoUrl}/blob/master/LICENSE`} target="_blank" rel="noopener noreferrer">MIT License</a>
          </div>
        </div>
        
        {/* Bottom */}
        <div className="border-t border-[#3a2f27] pt-8 flex flex-col md:flex-row justify-between items-center gap-4">
          <p className="text-gray-400 text-sm text-center md:text-left">
            © {new Date().getFullYear()} 9Router Pro. Based on the original{" "}
            <a className="hover:text-white transition-colors underline underline-offset-2" href="https://github.com/decolua/9router" target="_blank" rel="noopener noreferrer">9Router by decolua</a>.
          </p>
          <div className="flex gap-6">
            <a className="text-gray-400 hover:text-white text-sm transition-colors" href={GITHUB_CONFIG.repoUrl} target="_blank" rel="noopener noreferrer">GitHub</a>
            <a className="text-gray-400 hover:text-white text-sm transition-colors" href="https://www.npmjs.com/package/9router-pro" target="_blank" rel="noopener noreferrer">NPM</a>
          </div>
        </div>
      </div>
    </footer>
  );
}


import React, { useState } from "react";
import { Menu, KeyRound, LogOut, ChevronDown } from "lucide-react";
import { IntegrationStatus } from "./IntegrationStatus";
import { useAuth } from "../../context/AuthContext";

export function Topbar({ onMenuClick }) {
  const { user, isAuthenticated, logout, openLoginModal } = useAuth();
  const [dropdownOpen, setDropdownOpen] = useState(false);

  async function handleLogout() {
    setDropdownOpen(false);
    await logout();
  }

  return (
    <header className="bg-white border-b border-slate-200 h-16 px-4 lg:px-6 flex items-center justify-between sticky top-0 z-30 shadow-xs">
      <div className="flex items-center space-x-3">
        <button
          type="button"
          onClick={onMenuClick}
          className="p-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 lg:hidden"
          aria-label="Open Navigation"
        >
          <Menu className="w-5 h-5" />
        </button>

        <div className="hidden sm:flex items-center space-x-2">
          <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
          <span className="text-xs font-semibold text-slate-700 tracking-wide">
            RECONAI CONSOLE
          </span>
        </div>
      </div>

      <div className="flex items-center space-x-3">
        <IntegrationStatus />

        {/* User Profile / Session Menu */}
        <div className="relative">
          {isAuthenticated && user ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setDropdownOpen((prev) => !prev)}
                className="flex items-center space-x-2 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 transition-colors text-left"
              >
                <div className="w-6 h-6 rounded-full bg-slate-800 text-white flex items-center justify-center text-xs font-semibold">
                  {user.role ? user.role[0] : "U"}
                </div>
                <div className="hidden md:block">
                  <div className="text-xs font-medium text-slate-900 leading-tight">
                    {user.email || user.userId || user.sub}
                  </div>
                  <div className="text-[10px] text-slate-500 leading-tight">
                    {user.role} {user.tenantId ? `• ${user.tenantId}` : ""}
                  </div>
                </div>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              </button>

              {dropdownOpen && (
                <div className="absolute right-0 mt-2 w-56 bg-white border border-slate-200 rounded-xl shadow-lg py-2 z-50 text-xs animate-in fade-in zoom-in-95 duration-100">
                  <div className="px-3 py-1.5 border-b border-slate-100 text-slate-500 font-medium">
                    Signed in as {user.role}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setDropdownOpen(false);
                      openLoginModal();
                    }}
                    className="w-full text-left px-3 py-2 text-slate-700 hover:bg-slate-50 flex items-center space-x-2 transition-colors"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>Switch Account</span>
                  </button>
                  <div className="border-t border-slate-100 my-1" />
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="w-full text-left px-3 py-2 text-rose-600 hover:bg-rose-50 flex items-center space-x-2 transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={openLoginModal}
              className="flex items-center space-x-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-medium transition-colors shadow-xs"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>Sign In</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}

import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { triggerHaptic } from '../utils/haptics';
import { sounds } from '../utils/soundEffects';

const MobileBottomNav = () => {
  const location = useLocation();
  const { i18n } = useTranslation();
  const isVi = i18n.language === 'vi';

  const navItems = [
    {
      to: '/dashboard',
      label: isVi ? 'Tổng quan' : 'Overview',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
        </svg>
      ),
    },
    {
      to: '/my-tasks',
      label: isVi ? 'Nhiệm vụ' : 'Tasks',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
        </svg>
      ),
    },
    {
      to: '/kanban',
      label: 'Kanban',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17V7m0 10a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2h2a2 2 0 012 2m0 10a2 2 0 002 2h2a2 2 0 002-2M9 7a2 2 0 012-2h2a2 2 0 012 2m0 10V7m0 10a2 2 0 002 2h2a2 2 0 002-2V7a2 2 0 00-2-2h-2a2 2 0 00-2 2" />
        </svg>
      ),
    },
    {
      to: '/calendar',
      label: isVi ? 'Lịch' : 'Calendar',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
        </svg>
      ),
    },
    {
      to: '/profile',
      label: isVi ? 'Hồ sơ' : 'Profile',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
        </svg>
      ),
    },
  ];

  return (
    <nav className="fixed bottom-0 left-0 right-0 px-3 pb-safe pt-1 z-40 lg:hidden pointer-events-none">
      <div className="pointer-events-auto max-w-md sm:max-w-lg mx-auto bg-white/95 dark:bg-slate-900/95 backdrop-blur-2xl border border-slate-200/85 dark:border-white/15 rounded-3xl p-1.5 shadow-[0_12px_32px_-8px_rgba(15,23,42,0.14),0_4px_12px_-4px_rgba(99,102,241,0.08)] dark:shadow-[0_10px_35px_rgba(0,0,0,0.5)] flex items-center justify-around transition-colors duration-300">
        {navItems.map((item) => {
          const isActive = location.pathname === item.to;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={() => {
                triggerHaptic('light');
                sounds.playPop();
              }}
              className="group relative flex flex-col items-center justify-center py-2 px-2 rounded-2xl flex-1 min-w-0 text-center transition-colors"
            >
              {isActive && (
                <motion.div
                  layoutId="mobileNavActivePill"
                  transition={{ type: 'spring', stiffness: 450, damping: 30 }}
                  className="absolute inset-0 bg-indigo-50 dark:bg-indigo-600/25 border border-indigo-200/90 dark:border-indigo-400/40 rounded-2xl shadow-xs dark:shadow-none"
                />
              )}
              <div
                className={`relative z-10 transition-all ${
                  isActive
                    ? 'text-indigo-600 dark:text-indigo-400 scale-110'
                    : 'text-slate-500 group-hover:text-slate-800 dark:text-slate-400 dark:group-hover:text-slate-200'
                }`}
              >
                {item.icon}
              </div>
              <span
                className={`relative z-10 text-[10px] font-bold mt-1 tracking-tight truncate max-w-full transition-colors ${
                  isActive
                    ? 'text-indigo-700 dark:text-white'
                    : 'text-slate-500 group-hover:text-slate-800 dark:text-slate-400 dark:group-hover:text-slate-200'
                }`}
              >
                {item.label}
              </span>
            </NavLink>
          );
        })}
      </div>
    </nav>
  );
};

export default MobileBottomNav;

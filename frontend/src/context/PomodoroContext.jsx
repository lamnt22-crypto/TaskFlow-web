import React, { createContext, useState, useEffect, useCallback, useContext } from 'react';
import { incrementPomodoro } from '../services/taskService';
import { AuthContext } from './AuthContext';

export const PomodoroContext = createContext();

const getStorageKey = (uid) => (uid ? `taskflow_pomodoro_${uid}` : null);

export const PomodoroProvider = ({ children }) => {
  const { user, isAuthenticated } = useContext(AuthContext);
  const userId = user?.userId || user?.id || null;

  const [activeTask, setActiveTask] = useState(null);
  const [timeLeft, setTimeLeft] = useState(25 * 60);
  const [initialTime, setInitialTime] = useState(25 * 60);
  const [isActive, setIsActive] = useState(false);
  const [isPaused, setIsPaused] = useState(false);

  // Restore saved Pomodoro timer session when user logs in / reloads
  useEffect(() => {
    if (!isAuthenticated || !userId) {
      setActiveTask(null);
      setIsActive(false);
      setIsPaused(false);
      return;
    }

    const key = getStorageKey(userId);
    if (!key) return;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!saved?.activeTask) return;

      let restoredTimeLeft = Number(saved.timeLeft ?? 25 * 60);
      if (saved.isActive && !saved.isPaused && saved.savedAt) {
        const elapsedSec = Math.max(0, Math.floor((Date.now() - saved.savedAt) / 1000));
        restoredTimeLeft = Math.max(0, restoredTimeLeft - elapsedSec);
      }

      setActiveTask(saved.activeTask);
      setInitialTime(Number(saved.initialTime ?? 25 * 60));
      setTimeLeft(restoredTimeLeft);
      setIsActive(restoredTimeLeft > 0 ? Boolean(saved.isActive) : false);
      setIsPaused(restoredTimeLeft > 0 ? Boolean(saved.isPaused) : false);
    } catch {
      // Ignore malformed stored state
    }
  }, [isAuthenticated, userId]);

  // Persist active Pomodoro session per user
  useEffect(() => {
    if (!userId) return;
    const key = getStorageKey(userId);
    if (!key) return;

    try {
      if (!activeTask) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(
          key,
          JSON.stringify({
            activeTask,
            timeLeft,
            initialTime,
            isActive,
            isPaused,
            savedAt: Date.now(),
          }),
        );
      }
    } catch {
      // Ignore storage quota issues
    }
  }, [userId, activeTask, timeLeft, initialTime, isActive, isPaused]);

  // Play a beep sound using Web Audio API
  const playBeep = useCallback(() => {
    try {
      const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const oscillator = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();

      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(880, audioCtx.currentTime);
      oscillator.frequency.exponentialRampToValueAtTime(440, audioCtx.currentTime + 0.5);

      gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 1);

      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);

      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 1);
    } catch (e) {
      console.warn('AudioContext not supported or blocked', e);
    }
  }, []);

  useEffect(() => {
    let interval = null;

    if (isActive && !isPaused && timeLeft > 0) {
      interval = setInterval(() => {
        setTimeLeft((time) => time - 1);
      }, 1000);
    } else if (timeLeft === 0 && isActive) {
      setIsActive(false);
      setIsPaused(false);
      playBeep();

      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('Hết giờ! ⏰', {
          body: activeTask
            ? `Bạn đã hoàn thành phiên tập trung cho: ${activeTask.title}`
            : 'Thời gian tập trung đã kết thúc!',
        });
      }

      if (activeTask && activeTask.id) {
        incrementPomodoro(activeTask.id).catch((err) => {
          console.error('Failed to increment pomodoro count', err);
        });
      }
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isActive, isPaused, timeLeft, playBeep, activeTask]);

  const startFocus = (task, customMinutes = 25) => {
    setActiveTask(task);
    const seconds = customMinutes * 60;
    setTimeLeft(seconds);
    setInitialTime(seconds);
    setIsActive(false);
    setIsPaused(false);
  };

  const startTimer = () => {
    setIsActive(true);
    setIsPaused(false);

    if ('Notification' in window && Notification.permission !== 'granted' && Notification.permission !== 'denied') {
      Notification.requestPermission();
    }
  };

  const togglePause = () => {
    if (isActive) {
      setIsPaused(!isPaused);
    }
  };

  const stopFocus = () => {
    setIsActive(false);
    setIsPaused(false);
    setActiveTask(null);
  };

  const updateTime = (totalSeconds) => {
    if (!isActive || isPaused) {
      setTimeLeft(totalSeconds);
      setInitialTime(totalSeconds);
    }
  };

  return (
    <PomodoroContext.Provider
      value={{
        activeTask,
        timeLeft,
        initialTime,
        isActive,
        isPaused,
        startFocus,
        togglePause,
        stopFocus,
        updateTime,
        startTimer,
      }}
    >
      {children}
    </PomodoroContext.Provider>
  );
};

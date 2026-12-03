import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/tokens.css';
import './styles/workbench.css';
import './styles/liquid-glass.css';
import App from './App';
import { noticeVM } from './viewmodels';

// 兜底：没有任何调用方 catch 的 API 失败也要让玩家看见，而不是静默失败。
window.addEventListener('unhandledrejection', (event) => {
  if (noticeVM.reportUnhandled(event.reason)) event.preventDefault();
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

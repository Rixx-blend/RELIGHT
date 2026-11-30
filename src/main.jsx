import React, { useState } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import DeepBrush from './components/DeepBrush.jsx';
import './index.css';

// Deux outils dans la même application : Relight (relighting) et Deep Brush (peinture).
function Root() {
  const [mode, setMode] = useState('relight');
  const toDeep = mode === 'relight';
  return (
    <>
      {toDeep ? <App /> : <DeepBrush />}
      <button
        onClick={() => setMode(toDeep ? 'deep' : 'relight')}
        className="fixed bottom-3 right-3 z-50 rounded-full border border-white/10 bg-neutral-900/90 px-3 py-1.5 text-xs text-neutral-200 shadow-lg backdrop-blur hover:bg-neutral-800"
      >
        {toDeep ? 'Ouvrir Deep Brush →' : '← Retour à Relight'}
      </button>
    </>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
);

import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/jetbrains-mono';
import 'katex/dist/katex.min.css';
import './styles/base.css';
import './styles/app.css';
import 'dockview-react/dist/styles/dockview.css';
import './styles/dock.css';
import './styles/editor.css';
import App from './App.jsx';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

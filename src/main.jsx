import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/jetbrains-mono';
import 'katex/dist/katex.min.css';
import './styles/base.css';
import './styles/app.css';
import 'dockview-react/dist/styles/dockview.css';
import './styles/dock.css';
import './styles/editor.css';
import './styles/custom.css';
import './styles/customize.css';
import App from './App.jsx';
import CanvasWindow from './custom/CanvasWindow.jsx';

// One of the user's own windows, or the app.
const Page = new URLSearchParams(location.search).has('canvas') ? CanvasWindow : App;

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Page />
  </React.StrictMode>
);

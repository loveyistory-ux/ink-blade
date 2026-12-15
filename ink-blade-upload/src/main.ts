import './ui/hud.css';
import { GameApp } from './app/GameApp';

const viewport = document.getElementById('viewport');
if (!viewport) {
  throw new Error('找不到 #viewport 渲染容器');
}

const app = new GameApp(viewport);
app.start();

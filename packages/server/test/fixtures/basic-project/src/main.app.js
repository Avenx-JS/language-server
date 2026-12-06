import { AvenxApp } from 'avenx-core/runtime';
import Counter from './components/counter/counter.component.js';
import UserCard from './components/user-card/user-card.component.js';
import AuthGuard from './guards/auth.guard.js';

const app = new AvenxApp({ target: '#app' });

app.register('Counter', Counter);
app.register('UserCard', UserCard);

app.initRouter({
  '': 'Home',
  '/account': { page: 'Home', guards: [AuthGuard] },
});

import { AuthProvider } from '@/context/AuthContext';
import { AppRouter } from '@/routes/AppRouter';

/**
 * Root application component wrapping the router with global authentication state.
 */
function App() {
  return (
    <AuthProvider>
      <AppRouter />
    </AuthProvider>
  );
}

export default App;

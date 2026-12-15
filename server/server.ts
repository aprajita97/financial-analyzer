import { createApp, analytics, lakebase, server } from '@databricks/appkit';
import { setupViewsRoutes } from './routes/views-routes';

createApp({
  plugins: [analytics(), lakebase(), server()],
  async onPluginsReady(appkit) {
    await setupViewsRoutes(appkit);
  },
}).catch(console.error);

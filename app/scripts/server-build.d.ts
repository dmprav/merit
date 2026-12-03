// Vite emits the TanStack server entry during the image build.
declare module "*/dist/server/server.js" {
  export function createApplication(environment: NodeJS.ProcessEnv): {
    origin: string;
    fetch(request: Request): Promise<Response>;
    verifyDatabase(): Promise<void>;
    close(): Promise<void>;
  };
}

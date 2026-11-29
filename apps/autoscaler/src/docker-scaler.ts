import http from 'node:http';

interface DockerContainerSummary {
  readonly Id: string;
  readonly Names: readonly string[];
  readonly Labels: Readonly<Record<string, string>>;
}

interface DockerContainerInspect {
  readonly Config: {
    readonly Image: string;
    readonly Env?: readonly string[];
    readonly Cmd?: readonly string[];
    readonly Labels?: Readonly<Record<string, string>>;
  };
  readonly HostConfig: {
    readonly NetworkMode?: string;
    readonly RestartPolicy?: { readonly Name?: string };
  };
  readonly NetworkSettings: {
    readonly Networks?: Readonly<Record<string, unknown>>;
  };
}

export class DockerSocketScaler {
  private readonly socketPath: string;
  private readonly serviceName: string;

  constructor(options: { readonly socketPath?: string; readonly serviceName?: string } = {}) {
    this.socketPath = options.socketPath ?? '/var/run/docker.sock';
    this.serviceName = options.serviceName ?? 'worker';
  }

  private requestJson<T>(method: string, path: string, body?: unknown): Promise<T> {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;

    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          socketPath: this.socketPath,
          path,
          method,
          headers: payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              }
            : {},
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            const status = res.statusCode ?? 500;
            if (status >= 400) {
              reject(new Error(`Docker API ${method} ${path} failed (${status}): ${raw}`));
              return;
            }
            resolve((raw ? JSON.parse(raw) : undefined) as T);
          });
        },
      );
      req.on('error', reject);
      if (payload) {
        req.write(payload);
      }
      req.end();
    });
  }

  async listWorkers(): Promise<readonly DockerContainerSummary[]> {
    const filters = encodeURIComponent(
      JSON.stringify({
        label: [`com.docker.compose.service=${this.serviceName}`],
        status: ['running'],
      }),
    );
    return this.requestJson<DockerContainerSummary[]>('GET', `/containers/json?filters=${filters}`);
  }

  async scaleTo(targetWorkers: number): Promise<void> {
    const running = await this.listWorkers();
    const diff = targetWorkers - running.length;

    if (diff > 0) {
      const template = running[0];
      if (!template) {
        throw new Error(`No running "${this.serviceName}" container found to clone`);
      }

      const inspect = await this.requestJson<DockerContainerInspect>(
        'GET',
        `/containers/${template.Id}/json`,
      );
      const networkNames = Object.keys(inspect.NetworkSettings.Networks ?? {});
      const primaryNetwork = networkNames[0];

      for (let i = 0; i < diff; i++) {
        const created = await this.requestJson<{ Id: string }>('POST', '/containers/create', {
          Image: inspect.Config.Image,
          Env: inspect.Config.Env,
          Cmd: inspect.Config.Cmd,
          Labels: {
            ...(inspect.Config.Labels ?? {}),
            'com.scraper.autoscaled': 'true',
          },
          HostConfig: {
            NetworkMode: primaryNetwork ?? inspect.HostConfig.NetworkMode,
            RestartPolicy: { Name: 'unless-stopped' },
          },
        });
        await this.requestJson('POST', `/containers/${created.Id}/start`);
      }
    } else if (diff < 0) {
      // Prefer stopping autoscaled replicas first; stop gracefully (SIGTERM, 15s grace)
      const sorted = [...running].sort((a, b) => {
        const aAuto = a.Labels['com.scraper.autoscaled'] === 'true' ? 0 : 1;
        const bAuto = b.Labels['com.scraper.autoscaled'] === 'true' ? 0 : 1;
        return aAuto - bAuto;
      });

      const toStop = sorted.slice(0, Math.abs(diff));
      for (const container of toStop) {
        await this.requestJson('POST', `/containers/${container.Id}/stop?t=15`);
        await this.requestJson('DELETE', `/containers/${container.Id}`);
      }
    }
  }
}

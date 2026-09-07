export function registerMapTools(
  configure: (input: {
    date: string;
    routeId?: string;
    eastWest?: string;
    northSouth?: string;
  }) => void,
  read: () => unknown,
) {
  const context = (
    document as Document & {
      modelContext?: {
        registerTool: (
          tool: unknown,
          options: { signal: AbortSignal },
        ) => void | Promise<void>;
      };
    }
  ).modelContext;
  if (!context?.registerTool) return () => {};
  const controller = new AbortController();
  const tools = [
    {
      name: 'configure_daylight_map',
      description:
        'Set the departure date, optional focused route, and travel directions on the daylight map.',
      inputSchema: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'ISO date YYYY-MM-DD' },
          routeId: { type: 'string' },
          eastWest: { type: 'string', enum: ['east', 'west'] },
          northSouth: { type: 'string', enum: ['north', 'south'] },
        },
        required: ['date'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false },
      execute: async (input: unknown) => {
        const p = input as {
          date: string;
          routeId?: string;
          eastWest?: string;
          northSouth?: string;
        };
        if (
          !p ||
          typeof p.date !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}$/.test(p.date) ||
          !Number.isFinite(Date.parse(p.date)) ||
          new Date(p.date).toISOString().slice(0, 10) !== p.date ||
          p.date < '2000-01-01' ||
          p.date > '2100-12-31' ||
          (p.eastWest && !['east', 'west'].includes(p.eastWest)) ||
          (p.northSouth && !['north', 'south'].includes(p.northSouth))
        )
          throw Error('Provide a valid date and supported directions.');
        configure(p);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        return read();
      },
    },
    {
      name: 'read_daylight_map',
      description:
        'Read the current departure date, directions, route, and available route IDs.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      execute: () => read(),
    },
  ];
  for (const tool of tools) {
    try {
      Promise.resolve(
        context.registerTool(tool, { signal: controller.signal }),
      ).catch(() => {});
    } catch {
      /* Optional; the visible map works without it. */
    }
  }
  return () => controller.abort();
}

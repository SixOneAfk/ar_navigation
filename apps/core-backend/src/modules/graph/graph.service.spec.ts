import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GraphService } from './graph.service';
import { DatabaseService } from '../database/database.service';
import { GraphEdge, GraphNode } from './graph.types';

const nodes: GraphNode[] = [
  { id: 'P0', x: 0, y: 0, row: 0, column: 0 },
  { id: 'P1', x: 1, y: 0, row: 0, column: 1 },
  { id: 'P2', x: 1, y: 1, row: 1, column: 1 },
];

const edges: GraphEdge[] = [
  { id: 'B0', from: 'P0', to: 'P1', distance: 3 },
  { id: 'B1', from: 'P1', to: 'P2', distance: 1 },
  { id: 'B2', from: 'P0', to: 'P2', distance: 10 },
];

describe('GraphService', () => {
  let service: GraphService;

  beforeEach(() => {
    const databaseService: Pick<DatabaseService, 'getGraphData'> = {
      getGraphData: jest.fn().mockResolvedValue({
        nodes,
        edges,
      }),
    };

    service = new GraphService(databaseService);
  });

  it('returns graph schemas for nodes and edges', () => {
    const schema = service.getGraphSchema();
    expect(schema.nodeSchema).toBeDefined();
    expect(schema.edgeSchema).toBeDefined();
  });

  it('uses the JSON branch distance when selecting a weighted path', async () => {
    const route = await service.computeRoute('P0', 'P2');
    expect(route.path).toEqual(['P0', 'P1', 'P2']);
    expect(route.totalDistance).toBe(4);
    expect(route.nodesDetail[0]?.id).toBe('P0');
    expect(route.nodesDetail[route.nodesDetail.length - 1]?.id).toBe('P2');
  });

  it('loads the Blender points and branch distances from the shared JSON asset', async () => {
    const graphData = await new DatabaseService().getGraphData();

    // Compare against the live file so the test survives map re-exports.
    const raw = JSON.parse(
      readFileSync(
        resolve(
          __dirname,
          '../../../../client/public/building_navigation.json',
        ),
        'utf8',
      ),
    ) as {
      points: Array<{ id: string; x: number; y: number }>;
      branches: Array<{
        id: string;
        from: string;
        to: string;
        distance: number;
      }>;
    };

    expect(graphData.nodes).toHaveLength(raw.points.length);
    expect(graphData.edges).toHaveLength(raw.branches.length);
    expect(graphData.nodes[0]).toMatchObject({
      id: raw.points[0].id,
      x: raw.points[0].x,
      y: raw.points[0].y,
    });
    const [firstBranch] = raw.branches;
    expect(graphData.edges[0]).toEqual({
      id: firstBranch.id,
      from: firstBranch.from,
      to: firstBranch.to,
      distance: firstBranch.distance,
    });
  });

  it('throws when node does not exist', async () => {
    await expect(service.computeRoute('MISSING', 'P2')).rejects.toThrow(
      'Node MISSING not found in graph',
    );
  });
});

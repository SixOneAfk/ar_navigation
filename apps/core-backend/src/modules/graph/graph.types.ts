export type GraphNode = {
  id: string;
  x: number;
  y: number;
  /** Grid cell; absent for connector points that sit outside the grid. */
  row?: number;
  column?: number;
};

export type GraphEdge = {
  id: string;
  from: string;
  to: string;
  distance: number;
};

export type PathNodeDetail = GraphNode;

export type PathResponse = {
  path: string[];
  totalDistance: number;
  nodesDetail: PathNodeDetail[];
};

export type Neighbor = {
  to: string;
  weight: number;
};

// The graph a new node takes (planning/core.md, Batch 9 step 2; design/core.md, "Written by graph and kind"): a rule over the kind and what the caller knows. A profile is in the default graph and a view in
// the views graph; an artifact or a folder is in the graph the caller gives it, which is the graph the address it was resolved from selected (design/packaging.md, "The address of a thread document": the alias
// `.threads` selects the threads graph, and the path of a node is relative to the root of its own graph), and in the default graph when it gives none (a path never names another content mirror:
// design/packaging.md, "Several content mirrors and the operations that take a path"); a block (and a link or a property that a node owns) takes the graph of the node it is built under.
import type { Engine, GraphName, Id } from '@aperas/core/apeironNgn/interface';

/** A node about to be created: its kind, the graph it is to be in when the caller knows it, and the node it is built under when it is not an artifact or a folder. */
export interface NewNode {
  readonly kind: string;
  /** The graph of an artifact or a folder: the graph of the address it was resolved from; the default graph when absent. */
  readonly graph?: GraphName;
  /** The container of a block, or the owner of a link or a property. */
  readonly under?: Id;
}

/** The graphs a new node can take by its kind alone: the default graph (a profile, and an artifact or a folder with no graph given) and the views graph. */
export interface GraphsOfKind {
  readonly defaultGraph: GraphName;
  readonly viewsGraph: GraphName;
}

/** The graph a new node takes. An error for a node whose graph the rule cannot give: a container it needs and was not given. */
export function graphOfNewNode(engine: Pick<Engine, 'graphOf'>, node: NewNode, graphs: GraphsOfKind): GraphName {
  switch (node.kind) {
    case 'Profile':
      return graphs.defaultGraph;
    case 'TreeView':
      return graphs.viewsGraph;
    case 'ArtifactNode':
    case 'FolderNode':
      return node.graph ?? graphs.defaultGraph;
    default: {
      if (node.under === undefined) throw new Error(`the graph of a new ${node.kind} needs the node it is built under`);
      const graph = engine.graphOf(node.under);
      if (graph === undefined) throw new Error(`the graph of a new ${node.kind} is the graph of ${node.under}, which is in no graph`);
      return graph;
    }
  }
}

import { expect } from 'chai';
import sinon from 'sinon';
import { Node } from '../core/Node';
import { PipelineProcessor } from '../core/PipelineProcessor';
import { NodeSupervisor } from '../core/NodeSupervisor';
import {
  BroadcastPreMessage,
  ChainStatus,
  NodeConfig,
  NodeSignal,
} from '../types/types';

describe('Pre chains', function () {
  let nodeSupervisor: NodeSupervisor;

  const preNode = (targetId: string) => ({
    chainId: '',
    services: [{ targetId, meta: { resolver: `http://${targetId}` } }],
    location: 'remote',
  });

  const buildNode = (pre: unknown[]) => {
    const node = new Node();
    node.setConfig({
      chainId: 'chain-1',
      services: [{ targetId: 'service' }],
      pre,
    } as unknown as NodeConfig);
    const processor = new PipelineProcessor({ targetId: 'service' });
    const digest = sinon.stub(processor, 'digest').resolves({ done: true });
    node.addPipeline([processor]);
    return { node, digest };
  };

  beforeEach(function () {
    nodeSupervisor = NodeSupervisor.retrieveService(true);
  });

  afterEach(function () {
    sinon.restore();
  });

  it('should execute every pre chain and keep their order', async function () {
    const called: (string | undefined)[] = [];
    nodeSupervisor.setBroadcastPreCallback(
      async (message: BroadcastPreMessage) => {
        const config = message.chain.config[0] as NodeConfig & {
          targetId?: string;
        };
        called.push(config.targetId);
        // the first pre chain answers last, the order must still be kept
        await new Promise((resolve) =>
          setTimeout(resolve, config.targetId === 'source-a' ? 20 : 0),
        );
        return { data: { from: config.targetId } };
      },
    );

    const { node, digest } = buildNode([
      [preNode('source-a')],
      [preNode('source-b')],
      [preNode('source-c')],
    ]);

    await node.execute({ main: 'data' });
    await node.getExecutionQueue();

    expect(called).to.have.members(['source-a', 'source-b', 'source-c']);
    expect(digest.firstCall.args[0]).to.deep.equal({
      origin: { main: 'data' },
      additionalData: [
        { from: 'source-a' },
        { from: 'source-b' },
        { from: 'source-c' },
      ],
    });
    expect(node.getStatus()).to.equal(ChainStatus.NODE_COMPLETED);
  });

  it('should target the node service as next target of each pre chain', async function () {
    const nextTargets: (string | undefined)[] = [];
    nodeSupervisor.setBroadcastPreCallback(
      async (message: BroadcastPreMessage) => {
        nextTargets.push(message.chain.config[0].nextTargetId);
        return { data: {} };
      },
    );

    const { node } = buildNode([[preNode('source-a')], [preNode('source-b')]]);

    await node.execute({ main: 'data' });
    await node.getExecutionQueue();

    expect(nextTargets).to.deep.equal(['service', 'service']);
  });

  it('should keep the other pre chains when one fails', async function () {
    nodeSupervisor.setBroadcastPreCallback(
      async (message: BroadcastPreMessage) => {
        const config = message.chain.config[0] as NodeConfig & {
          targetId?: string;
        };
        if (config.targetId === 'source-b') {
          throw new Error('source-b unreachable');
        }
        return { data: { from: config.targetId } };
      },
    );

    const { node, digest } = buildNode([
      [preNode('source-a')],
      [preNode('source-b')],
      [preNode('source-c')],
    ]);

    await node.execute({ main: 'data' });
    await node.getExecutionQueue();

    expect(digest.firstCall.args[0]).to.deep.equal({
      origin: { main: 'data' },
      additionalData: [{ from: 'source-a' }, undefined, { from: 'source-c' }],
    });
  });

  it('should not execute the pre chains again when the node resumes', async function () {
    const preCallback = sinon.stub().resolves({ data: { from: 'source-a' } });
    nodeSupervisor.setBroadcastPreCallback(preCallback);

    const node = new Node();
    node.setConfig({
      chainId: 'chain-1',
      services: [{ targetId: 'service' }],
      signalQueue: [NodeSignal.NODE_SUSPEND],
      pre: [[preNode('source-a')], [preNode('source-b')]],
    } as unknown as NodeConfig);
    const processor = new PipelineProcessor({ targetId: 'service' });
    sinon.stub(processor, 'digest').resolves({ done: true });
    node.addPipeline([processor]);
    const terminate = sinon.stub(Node, 'terminate').resolves();

    await node.execute({ main: 'data' });
    await node.getExecutionQueue();
    expect(preCallback.callCount).to.equal(2);

    const resumed = {
      origin: { main: 'processed' },
      additionalData: [{ from: 'source-a' }, { from: 'source-a' }],
    };
    await node.enqueueSignals([NodeSignal.NODE_RESUME], { data: resumed });
    await node.getExecutionQueue();

    expect(preCallback.callCount).to.equal(2);
    expect(terminate.calledOnce).to.be.true;
    expect(terminate.firstCall.args[1][0].data).to.deep.equal({
      origin: { main: 'processed' },
      additionalData: [{ from: 'source-a' }, { from: 'source-a' }],
    });
  });

  it('should still handle a single pre chain', async function () {
    nodeSupervisor.setBroadcastPreCallback(async () => ({
      data: { from: 'source-a' },
    }));

    const { node, digest } = buildNode([[preNode('source-a')]]);

    await node.execute({ main: 'data' });
    await node.getExecutionQueue();

    expect(digest.firstCall.args[0]).to.deep.equal({
      origin: { main: 'data' },
      additionalData: [{ from: 'source-a' }],
    });
  });
});

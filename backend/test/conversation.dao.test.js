import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createConversation,
  findConversationById,
  findConversationsByUserAndProject,
  updateConversationLastMessageAt,
} from '../src/DAO/conversation.dao.js';
import { createMessage, findMessageById, findMessagesByConversation } from '../src/DAO/messages.dao.js';
import Message from '../src/models/messages.model.js';

let database;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
});

after(async () => {
  await mongoose.disconnect();
  if (database) await database.stop();
});

test('lists only the user and project conversations, most recently active first', async () => {
  const user = new mongoose.Types.ObjectId();
  const project = new mongoose.Types.ObjectId();
  const first = await createConversation({ user, project });
  const second = await createConversation({ user, project });
  await createConversation({ user: new mongoose.Types.ObjectId(), project });
  await createConversation({ user, project: new mongoose.Types.ObjectId() });

  const recent = new Date(second.lastMessageAt.getTime() + 60_000);
  const updated = await updateConversationLastMessageAt(first.id, recent);
  assert.deepEqual(updated.lastMessageAt, recent);

  await updateConversationLastMessageAt(first.id, first.lastMessageAt);
  const reloaded = await findConversationById(first.id);
  assert.deepEqual(reloaded.lastMessageAt, recent);

  const conversations = await findConversationsByUserAndProject(user, project);
  assert.deepEqual(conversations.map(({ id }) => id), [first.id, second.id]);
});

test('loads chronological conversation history with assistant and tool messages', async () => {
  const user = new mongoose.Types.ObjectId();
  const project = new mongoose.Types.ObjectId();
  const conversation = await createConversation({ user, project });
  const otherConversation = await createConversation({ user, project });
  const toolResult = await createMessage({
    conversation: conversation.id,
    role: 'tool',
    content: 'package.json',
    tool_call_id: 'call-1',
  });
  const toolCall = await createMessage({
    conversation: conversation.id,
    role: 'assistant',
    tool_calls: [{ name: 'listFiles', args: { path: '.' }, tool_call_id: 'call-1' }],
  });
  await createMessage({ conversation: otherConversation.id, content: 'Different conversation' });

  await Message.collection.updateOne(
    { _id: toolResult._id },
    { $set: { createdAt: new Date(toolCall.createdAt.getTime() + 1) } },
  );

  const history = await findMessagesByConversation(conversation.id);
  assert.deepEqual(history.map(({ id }) => id), [toolCall.id, toolResult.id]);
  assert.equal(history[0].tool_calls[0].tool_call_id, 'call-1');
  assert.deepEqual(history[0].tool_calls[0].args, { path: '.' });

  const reloaded = await findMessageById(toolResult.id);
  assert.equal(reloaded.tool_call_id, 'call-1');
  assert.equal(reloaded.content, 'package.json');
});

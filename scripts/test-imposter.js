import assert from 'assert';
import {
  activeImposterGames,
  startImposterLobby,
  handleImposterJoin,
  startImposterMatch,
  handleImposterTurnMessage,
  resolveVotingPhase,
  finalizeImposterGame,
  cleanUpGameSession,
  imposterComposer,
} from '../src/games/imposter.js';
import { db, getUserEconomy, addBits } from '../src/db.js';

// Mock Telegram API Factory
function createMockApi() {
  return {
    sentMessages: [],
    editedMessages: [],
    deletedMessages: [],
    async sendMessage(chatId, text, options = {}) {
      const msg = { message_id: Math.floor(Math.random() * 100000) + 1, chat: { id: chatId }, text, options };
      this.sentMessages.push(msg);
      return msg;
    },
    async editMessageText(chatId, messageId, text, options = {}) {
      const edit = { chatId, messageId, text, options };
      this.editedMessages.push(edit);
      return edit;
    },
    async deleteMessage(chatId, messageId) {
      this.deletedMessages.push({ chatId, messageId });
      return true;
    },
    async getChatMember(chatId, userId) {
      return { status: 'member' };
    },
    async getMe() {
      return { username: 'Kaelg_Bot' };
    },
  };
}

// Mock Telegram Context Factory
function createMockCtx({
  chatId = '-1009999999',
  userId = 1001,
  firstName = 'Alice',
  username = 'alice',
  text = '',
  chatType = 'supergroup',
  replyToMessageId = null,
  api = null,
} = {}) {
  const mockApi = api || createMockApi();
  const msgObj = {
    message_id: Math.floor(Math.random() * 100000) + 1,
    chat: { id: chatId },
    text,
    from: { id: userId, first_name: firstName, username },
  };
  if (replyToMessageId) {
    msgObj.reply_to_message = { message_id: replyToMessageId };
  }
  return {
    chat: { id: chatId, type: chatType, title: 'Test Gaming Arena' },
    from: { id: userId, first_name: firstName, username },
    message: msgObj,
    api: mockApi,
    me: { username: 'Kaelg_Bot' },
    async reply(replyText, options = {}) {
      return await mockApi.sendMessage(chatId, replyText, options);
    },
  };
}

// Helper to seed user Bits in DB directly
async function seedUserBits(userId, username, fullName, bits) {
  await db.execute({
    sql: `
      INSERT INTO user_economy (user_id, username, full_name, bits, total_earned, updated_at)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET
        bits = excluded.bits,
        total_earned = excluded.total_earned,
        username = excluded.username,
        full_name = excluded.full_name
    `,
    args: [userId, username, fullName, bits, bits],
  });
}

async function runTests() {
  console.log('🧪 Starting Imposter & Economy Edge-Case Suite...\n');
  let passed = 0;
  let failed = 0;

  const mockApi = createMockApi();

  // Test 1: Double-Join Debounce (Economy Safety)
  try {
    const testChatId = '-1001000001';
    await cleanUpGameSession(testChatId);

    const aliceId = 7771;
    const hostId = 7770;

    // Seed Host and Alice
    await seedUserBits(hostId, 'host', 'Host User', 500);
    await seedUserBits(aliceId, 'alice', 'Alice Tester', 100);

    // Host starts lobby
    const hostCtx = createMockCtx({ chatId: testChatId, userId: hostId, firstName: 'Host', api: mockApi });
    await startImposterLobby(hostCtx);

    const session = activeImposterGames.get(testChatId);
    assert(session, 'Lobby should be created');

    // Fire two simultaneous/rapid joins for Alice
    const aliceCtx = createMockCtx({ chatId: testChatId, userId: aliceId, firstName: 'Alice', chatType: 'private', api: mockApi });
    await Promise.all([
      handleImposterJoin(aliceCtx, testChatId),
      handleImposterJoin(aliceCtx, testChatId),
    ]);

    // Check Alice's balance
    const aliceEco = await getUserEconomy(aliceId);
    assert.strictEqual(aliceEco.bits, 50, `Alice should have exactly 50 Bits remaining (had 100, staked 50), found: ${aliceEco.bits}`);

    // Check player list in session
    const aliceEntries = session.players.filter((p) => p.userId === aliceId);
    assert.strictEqual(aliceEntries.length, 1, `Alice should appear exactly once in players array, found: ${aliceEntries.length}`);

    await cleanUpGameSession(testChatId);
    console.log('✔ [Test 1] Double-Join Debounce (Economy Safety): PASSED');
    passed++;
  } catch (err) {
    console.error('❌ [Test 1] Double-Join Debounce FAILED:', err.message);
    failed++;
  }

  // Test 2: Lobby Cancellation Refund
  try {
    const testChatId = '-1001000002';
    await cleanUpGameSession(testChatId);

    const p1 = 8001, p2 = 8002, p3 = 8003;
    await seedUserBits(p1, 'alice', 'Alice', 100);
    await seedUserBits(p2, 'bob', 'Bob', 100);
    await seedUserBits(p3, 'charlie', 'Charlie', 100);

    // P1 hosts lobby (staked 50, remaining 50)
    const hostCtx = createMockCtx({ chatId: testChatId, userId: p1, firstName: 'Alice', api: mockApi });
    await startImposterLobby(hostCtx);

    // P2 and P3 join (each staked 50, remaining 50)
    await handleImposterJoin(createMockCtx({ chatId: testChatId, userId: p2, firstName: 'Bob', chatType: 'private', api: mockApi }), testChatId);
    await handleImposterJoin(createMockCtx({ chatId: testChatId, userId: p3, firstName: 'Charlie', chatType: 'private', api: mockApi }), testChatId);

    const session = activeImposterGames.get(testChatId);
    assert.strictEqual(session.pot, 150, 'Pot should be 150 (3 * 50)');

    // Trigger cancel game by host
    const cancelCtx = createMockCtx({ chatId: testChatId, userId: p1, firstName: 'Alice', text: '/cancelgame', api: mockApi });
    
    // Simulate cancel handler
    await cleanUpGameSession(testChatId, true);

    // Verify session pruned
    assert(!activeImposterGames.has(testChatId), 'Session should be pruned from activeImposterGames');

    // Verify all 3 refunded to 100 Bits
    const eco1 = await getUserEconomy(p1);
    const eco2 = await getUserEconomy(p2);
    const eco3 = await getUserEconomy(p3);

    assert.strictEqual(eco1.bits, 100, `Alice should have 100 Bits refunded, found: ${eco1.bits}`);
    assert.strictEqual(eco2.bits, 100, `Bob should have 100 Bits refunded, found: ${eco2.bits}`);
    assert.strictEqual(eco3.bits, 100, `Charlie should have 100 Bits refunded, found: ${eco3.bits}`);

    console.log('✔ [Test 2] Lobby Cancellation Refund: PASSED');
    passed++;
  } catch (err) {
    console.error('❌ [Test 2] Lobby Cancellation Refund FAILED:', err.message);
    failed++;
  }

  // Test 3: Spectator Chat Non-Interference
  try {
    const testChatId = '-1001000003';
    await cleanUpGameSession(testChatId);

    const session = {
      gameId: 'test_game_3',
      chatId: testChatId,
      hostUserId: '9001',
      hostName: 'Alice',
      dashboardMessageId: 88888,
      status: 'clues',
      pot: 150,
      players: [
        { userId: 9001, fullName: 'Alice', isAlive: true, consecutiveTimeouts: 0 },
        { userId: 9002, fullName: 'Bob', isAlive: true, consecutiveTimeouts: 0 },
        { userId: 9003, fullName: 'Charlie', isAlive: true, consecutiveTimeouts: 0 },
      ],
      imposterIds: [9003],
      turnOrder: [9001, 9002, 9003],
      currentTurnIndex: 0,
      roundNumber: 1,
      clues: new Map(),
      turnTimer: null,
      turnTicker: null,
    };
    activeImposterGames.set(testChatId, session);

    // Spectator (user 9999) or Dead player sends message
    const spectatorCtx = createMockCtx({
      chatId: testChatId,
      userId: 9999,
      firstName: 'Spectator',
      text: 'Hey guys who do you think is the imposter?',
      replyToMessageId: 88888,
      api: mockApi,
    });

    const consumed = await handleImposterTurnMessage(spectatorCtx);
    assert.strictEqual(consumed, false, 'Message from spectator must NOT be consumed as a clue');
    assert.strictEqual(session.currentTurnIndex, 0, 'Turn index should not advance for spectator message');
    assert.strictEqual(session.clues.size, 0, 'No clues should be logged');

    // Active player (Alice = 9001) sends normal chatter WITHOUT replying to dashboard
    const aliceBanterCtx = createMockCtx({
      chatId: testChatId,
      userId: 9001,
      firstName: 'Alice',
      text: 'Hold on let me think guys',
      replyToMessageId: null, // NOT a reply to the dashboard!
      api: mockApi,
    });
    const banterConsumed = await handleImposterTurnMessage(aliceBanterCtx);
    assert.strictEqual(banterConsumed, false, 'Active player chatter without replying to dashboard must NOT be consumed');
    assert.strictEqual(session.currentTurnIndex, 0, 'Turn index should still remain 0');
    assert.strictEqual(session.clues.size, 0, 'No clues should be logged for unreplied banter');

    // Alive player out of turn (Bob = 9002 speaks during Alice's turn)
    const bobCtx = createMockCtx({
      chatId: testChatId,
      userId: 9002,
      firstName: 'Bob',
      text: 'Wait for my clue!',
      replyToMessageId: 88888,
      api: mockApi,
    });

    const bobConsumed = await handleImposterTurnMessage(bobCtx);
    assert.strictEqual(bobConsumed, false, 'Message from player speaking out of turn must NOT be consumed');
    assert.strictEqual(session.currentTurnIndex, 0, 'Turn index should still remain 0');

    // Active player (Alice = 9001) submits clue by properly replying to dashboard
    const aliceClueCtx = createMockCtx({
      chatId: testChatId,
      userId: 9001,
      firstName: 'Alice',
      text: 'Found in cold places',
      replyToMessageId: 88888,
      api: mockApi,
    });
    const clueConsumed = await handleImposterTurnMessage(aliceClueCtx);
    assert.strictEqual(clueConsumed, true, 'Active player replying to dashboard must be consumed as a clue');
    assert.strictEqual(session.currentTurnIndex, 1, 'Turn index should advance to 1');
    assert.strictEqual(session.clues.get(9001), 'Found in cold places', 'Clue should be recorded');

    await cleanUpGameSession(testChatId);
    console.log('✔ [Test 3] Spectator Chat Non-Interference: PASSED');
    passed++;
  } catch (err) {
    console.error('❌ [Test 3] Spectator Chat Non-Interference FAILED:', err.message);
    failed++;
  }

  // Test 4: First-Speaker Shield (100-Round Simulation)
  try {
    for (let i = 0; i < 100; i++) {
      const testChatId = `-1009000${i}`;
      const session = {
        gameId: `test_sim_${i}`,
        chatId: testChatId,
        status: 'lobby',
        players: [
          { userId: 1, fullName: 'P1', isAlive: true },
          { userId: 2, fullName: 'P2', isAlive: true },
          { userId: 3, fullName: 'P3', isAlive: true },
          { userId: 4, fullName: 'P4', isAlive: true },
        ],
        pot: 200,
        imposterIds: [],
        clues: new Map(),
        imposterGuessesLeft: new Map(),
      };

      await startImposterMatch(session, mockApi);

      assert.strictEqual(session.turnOrder.length, 4, 'Turn order should include all 4 players');
      const firstSpeakerId = session.turnOrder[0];
      const isFirstSpeakerImposter = session.imposterIds.includes(firstSpeakerId);

      assert.strictEqual(
        isFirstSpeakerImposter,
        false,
        `Round ${i + 1}: First speaker (ID: ${firstSpeakerId}) was an Imposter (${session.imposterIds})! First-Speaker Shield breached.`
      );

      await cleanUpGameSession(testChatId);
    }
    console.log('✔ [Test 4] First-Speaker Shield (100 Simulations): PASSED');
    passed++;
  } catch (err) {
    console.error('❌ [Test 4] First-Speaker Shield FAILED:', err.message);
    failed++;
  }

  // Test 5: Voting Timeout & Inactive Voter Recovery
  try {
    const testChatId = '-1001000005';
    await cleanUpGameSession(testChatId);

    const session = {
      gameId: 'test_game_5',
      chatId: testChatId,
      status: 'voting',
      pot: 150,
      roundNumber: 1,
      players: [
        { userId: 501, fullName: 'Alice', isAlive: true },
        { userId: 502, fullName: 'Bob', isAlive: true },
        { userId: 503, fullName: 'Charlie', isAlive: true },
      ],
      imposterIds: [502], // Bob is Imposter
      secretWord: 'Airport',
      category: 'Places',
      votes: new Map(),
      clues: new Map(),
      turnOrder: [501, 502, 503],
      currentTurnIndex: 0,
      imposterGuessesLeft: new Map([[502, 3]]),
    };
    activeImposterGames.set(testChatId, session);

    // Alice votes for Bob (502). Bob & Charlie abstain / do not vote (simulated timeout)
    session.votes.set(501, '502');

    // Trigger voting resolution (as happens on timeout)
    await resolveVotingPhase(session, mockApi);

    // Bob should be eliminated as majority voted for Bob (1 vote > 0 votes)
    const bob = session.players.find((p) => p.userId === 502);
    assert.strictEqual(bob.isAlive, false, 'Bob should have been eliminated by Alice single decisive vote on timeout');
    assert.strictEqual(session.status, 'ended', 'Game should conclude in Civilian Victory since the sole imposter (Bob) was eliminated');

    await cleanUpGameSession(testChatId);
    console.log('✔ [Test 5] Voting Timeout & Inactive Voter Recovery: PASSED');
    passed++;
  } catch (err) {
    console.error('❌ [Test 5] Voting Timeout & Inactive Voter Recovery FAILED:', err.message);
    failed++;
  }

  // Test 6: Uneven Pot Payout (Floor Division & No Float Leaks)
  try {
    const testChatId = '-1001000006';
    await cleanUpGameSession(testChatId);

    const p1 = 6001, p2 = 6002, p3 = 6003;
    await seedUserBits(p1, 'civ1', 'Civilian One', 0);
    await seedUserBits(p2, 'civ2', 'Civilian Two', 0);
    await seedUserBits(p3, 'imp1', 'Imposter One', 0);

    const session = {
      gameId: 'test_game_6',
      chatId: testChatId,
      status: 'clues',
      pot: 200, // Uneven or standard pot (e.g. 200 / 2 = 100)
      secretWord: 'Guitar',
      category: 'Objects',
      players: [
        { userId: p1, fullName: 'Civilian One', username: 'civ1', isAlive: true },
        { userId: p2, fullName: 'Civilian Two', username: 'civ2', isAlive: true },
        { userId: p3, fullName: 'Imposter One', username: 'imp1', isAlive: false },
      ],
      imposterIds: [p3],
    };
    activeImposterGames.set(testChatId, session);

    // Finalize as civilian victory (2 survivors)
    await finalizeImposterGame(session, mockApi, 'civilians', 'Civilians found the imposter!');

    // Payout should be Math.floor(200 / 2) = 100 each
    const eco1 = await getUserEconomy(p1);
    const eco2 = await getUserEconomy(p2);
    const eco3 = await getUserEconomy(p3);

    assert.strictEqual(eco1.bits, 100, `Civilian 1 should receive exactly 100 Bits, found: ${eco1.bits}`);
    assert.strictEqual(eco2.bits, 100, `Civilian 2 should receive exactly 100 Bits, found: ${eco2.bits}`);
    assert.strictEqual(eco3.bits, 0, `Imposter should receive 0 Bits, found: ${eco3.bits}`);
    assert(Number.isInteger(eco1.bits), 'Payout must be a clean integer');

    // Test uneven pot (e.g. 175 Bits pot divided by 2 surviving civilians -> 87 Bits each, floor division)
    const testChatIdUneven = '-1001000007';
    await seedUserBits(p1, 'civ1', 'Civilian One', 0);
    await seedUserBits(p2, 'civ2', 'Civilian Two', 0);

    const unevenSession = {
      gameId: 'test_game_uneven',
      chatId: testChatIdUneven,
      status: 'clues',
      pot: 175,
      secretWord: 'Pizza',
      category: 'Food',
      players: [
        { userId: p1, fullName: 'Civilian One', username: 'civ1', isAlive: true },
        { userId: p2, fullName: 'Civilian Two', username: 'civ2', isAlive: true },
        { userId: p3, fullName: 'Imposter One', username: 'imp1', isAlive: false },
      ],
      imposterIds: [p3],
    };
    await finalizeImposterGame(unevenSession, mockApi, 'civilians', 'Civilians won uneven pot!');

    const ecoUneven1 = await getUserEconomy(p1);
    const ecoUneven2 = await getUserEconomy(p2);

    assert.strictEqual(ecoUneven1.bits, 87, `Civilian 1 should receive 87 Bits with floor division (175/2), found: ${ecoUneven1.bits}`);
    assert.strictEqual(ecoUneven2.bits, 87, `Civilian 2 should receive 87 Bits with floor division (175/2), found: ${ecoUneven2.bits}`);
    assert(Number.isInteger(ecoUneven1.bits), 'Uneven payout must be a clean integer');

    await cleanUpGameSession(testChatId);
    await cleanUpGameSession(testChatIdUneven);
    console.log('✔ [Test 6] Uneven Pot Payout (Floor Division & No Float Leaks): PASSED');
    passed++;
  } catch (err) {
    console.error('❌ [Test 6] Uneven Pot Payout FAILED:', err.message);
    failed++;
  }

  console.log(`\n========================================`);
  console.log(`Total: ${passed + failed} | Passed: ${passed} | Failed: ${failed}`);
  console.log(`========================================\n`);

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTests().catch((err) => {
  console.error('Fatal Test Runner Error:', err);
  process.exit(1);
});


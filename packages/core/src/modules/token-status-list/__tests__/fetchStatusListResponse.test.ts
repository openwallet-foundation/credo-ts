import nock from 'nock'
import { getAgentOptions } from '../../../../tests'
import { Agent } from '../../../agent/Agent'
import { fetchStatusListResponse } from '../fetchStatusListResponse'

describe('fetchStatusListResponse', () => {
  const agent = new Agent(getAgentOptions('fetchStatusListResponse'))
  const uri = 'https://example.com/status-list'
  const init = { headers: { Accept: 'application/statuslist+jwt' } }

  const mockStatusList = (statusList: string) =>
    nock('https://example.com')
      .get('/status-list')
      .reply(200, statusList, { 'Content-Type': 'application/statuslist+jwt' })

  afterEach(() => {
    nock.cleanAll()
  })

  test('shares a running download of the same status list', async () => {
    // Only one response is mocked, so a second download would fail
    const scope = mockStatusList('status-list')

    const responses = await Promise.all([
      fetchStatusListResponse(agent.context, uri, init),
      fetchStatusListResponse(agent.context, uri, init),
    ])

    expect(scope.isDone()).toBe(true)
    expect(await Promise.all(responses.map((response) => response.text()))).toEqual(['status-list', 'status-list'])
    expect(responses[0].headers.get('Content-Type')).toBe('application/statuslist+jwt')
  })

  test('downloads the status list again once the previous download finished', async () => {
    mockStatusList('first')
    expect(await (await fetchStatusListResponse(agent.context, uri, init)).text()).toBe('first')

    mockStatusList('second')
    expect(await (await fetchStatusListResponse(agent.context, uri, init)).text()).toBe('second')
  })
})

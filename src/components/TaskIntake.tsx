import { useState, useRef, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import { Send, Cpu, Image as ImageIcon, Code, PenTool, LayoutDashboard } from 'lucide-react';
import type { Tool, Message } from '../types';
import { determineToolsToTry } from '../utils/routing';
import './TaskIntake.css';

interface TaskIntakeProps {
  tools: Tool[];
  config: Record<string, string>;
  messages: Message[];
  onUpdateMessages: (updater: (prev: Message[]) => Message[]) => void;
}

export function TaskIntake({ tools, config, messages, onUpdateMessages }: TaskIntakeProps) {
  const [prompt, setPrompt] = useState('');
  const [isExecuting, setIsExecuting] = useState(false);
  const [streamingMsgId, setStreamingMsgId] = useState<string | null>(null);
  const [bossAiOverride, setBossAiOverride] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);


  // executeCloudApi has been moved to main process for security.

  const handleExecute = async () => {
    if (!prompt.trim()) return;
    
    const userPrompt = prompt.trim();
    const newUserMsgId = crypto.randomUUID();
    const newAiMsgId = crypto.randomUUID();
    
    onUpdateMessages(prev => [...prev, { id: newUserMsgId, role: 'user', content: userPrompt }]);
    setPrompt('');
    setIsExecuting(true);

    const connectedTools = tools.filter(t => t.status === 'connected');
    
    if (connectedTools.length === 0) {
      onUpdateMessages(prev => [...prev, { id: newAiMsgId, role: 'assistant', content: 'NO CONNECTED WORKERS — CHECK SETTINGS.' }]);
      setIsExecuting(false);
      return;
    }

    const toolsToTry = determineToolsToTry(userPrompt, connectedTools, config, bossAiOverride);

    let success = false;
    let errorLogs: string[] = [];
    for (const tool of toolsToTry) {
        onUpdateMessages(prev => {
          const filtered = prev.filter(m => m.id !== newAiMsgId);
          return [...filtered, { id: newAiMsgId, role: 'assistant', content: '...', tool }];
        });
        
        try {
            const historyForApi = [
              ...messages.map(m => ({ role: m.role, content: m.content })),
              { role: 'user', content: userPrompt }
            ];

            let result = '';
            if (tool.isHttp) {
                if (!window.electronAPI) throw new Error('ELECTRON API NOT FOUND.');
                
                await new Promise<void>((resolve, reject) => {
                    const reqId = crypto.randomUUID();
                    setStreamingMsgId(newAiMsgId);
                    window.electronAPI!.offStreamChunk();
                    window.electronAPI!.offStreamEnd();

                    window.electronAPI!.onStreamChunk((resReqId, chunk) => {
                        if (resReqId === reqId) {
                            onUpdateMessages(prev => {
                                const msgs = [...prev];
                                const idx = msgs.findIndex(m => m.id === newAiMsgId);
                                if (idx !== -1) {
                                    if (msgs[idx].content === '...') msgs[idx].content = '';
                                    msgs[idx].content += chunk;
                                }
                                return msgs;
                            });
                        }
                    });

                    window.electronAPI!.onStreamEnd((resReqId, error) => {
                        if (resReqId === reqId) {
                            window.electronAPI!.offStreamChunk();
                            window.electronAPI!.offStreamEnd();
                            setStreamingMsgId(null);
                            if (error) {
                                reject(new Error(error.startsWith('Error:') ? error.substring(7) : error));
                            } else {
                                resolve();
                            }
                        }
                    });

                    window.electronAPI!.streamTool(tool, historyForApi, reqId);
                });
            } else {
                if (!window.electronAPI) throw new Error('ELECTRON API NOT FOUND.');
                result = await window.electronAPI.executeTool(tool.command, tool.isHttp, historyForApi);
                
                await new Promise(resolve => setTimeout(resolve, 300));
                
                onUpdateMessages(prev => {
                   const filtered = prev.filter(m => m.id !== newAiMsgId);
                   return [...filtered, { id: newAiMsgId, role: 'assistant', content: result, tool }];
                });
            }
            
            success = true;
            break; 
        } catch (e: any) {
            console.warn(`${tool.name} failed:`, e.message);
            errorLogs.push(`- **${tool.name}**: ${e.message}`);
        }
    }

    if (!success) {
        onUpdateMessages(prev => {
          const filtered = prev.filter(m => m.id !== newAiMsgId);
          return [...filtered, { 
            id: newAiMsgId, 
            role: 'assistant', 
            content: `**Execution Failed.**\n\nAll available providers failed to complete the task:\n${errorLogs.join('\n')}` 
          }];
        });
    }
    
    setIsExecuting(false);
  };

  const getSpecialtyIcon = (specialty: string) => {
    switch (specialty) {
      case 'code': return <Code size={14} />;
      case 'images': return <ImageIcon size={14} />;
      case 'writing': return <PenTool size={14} />;
      case 'reasoning': return <LayoutDashboard size={14} />;
      default: return <Cpu size={14} />;
    }
  };

  return (
    <div className="task-intake chat-layout">
      <div className="chat-history output-pane glass-panel">
        <div className="chat-history-inner" style={{ maxWidth: '900px', width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '1.5rem', height: '100%' }}>
        {messages.length === 0 && (
          <div className="empty-chat-hint">AWAITING INPUT...</div>
        )}
        {messages.map(msg => (
          <div key={msg.id} className={`chat-message ${msg.role} animate-fade-in ${streamingMsgId === msg.id ? 'is-streaming' : ''}`}>
            {msg.role === 'assistant' && msg.tool && (
              <div className="routing-badge">
                {getSpecialtyIcon(msg.tool.specialty)}
                <span><strong>{msg.tool.name}</strong></span>
              </div>
            )}
            <div className="message-content">
              {msg.content === '...' && isExecuting ? (
                <div className="loading-state inline">
                  <div className="loader pulse"></div>
                  <span>THINKING...</span>
                </div>
              ) : msg.role === 'assistant' ? (
                <div className="markdown-body">
                  <ReactMarkdown>{msg.content}</ReactMarkdown>
                </div>
              ) : (
                <pre>{msg.content}</pre>
              )}
            </div>
          </div>
        ))}
        <div ref={messagesEndRef} />
        </div>
      </div>

      <div className="intake-input-container glass-panel">
        <div className="intake-main-row">
          <textarea 
            placeholder="ENTER COMMAND OR PROMPT FOR SYSTEM..."
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleExecute();
              }
            }}
            disabled={isExecuting}
            className="intake-textarea"
          />
          <div className="intake-actions-right">
            <select 
              className="boss-ai-select"
              value={bossAiOverride}
              onChange={e => setBossAiOverride(e.target.value)}
            >
              <option value="">AUTO (BOSS AI)</option>
              {tools.filter(t => t.status === 'connected').map(t => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
            <div className="intake-actions-bottom-right">
              <button 
                className={`execute-btn ${isExecuting ? 'loading' : ''}`} 
                onClick={handleExecute}
                disabled={isExecuting || !prompt.trim()}
              >
                {isExecuting ? <div className="loader"></div> : <><Send size={18} /> <span>SEND</span></>}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

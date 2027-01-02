// Only fixed messages and numeric diagnostics are persisted; never serialize upstream
// payloads, exception messages, request URLs, headers or authentication credentials.
const messages={
  AUTH_MISSING:'인증키가 설정되지 않았습니다.',
  AUTH_REJECTED:'공고 목록 인증 또는 사용승인이 거부되었습니다.',
  HTTP_ERROR:'HTTP 응답 오류',
  HTTP_RATE_LIMITED:'HTTP 호출 한도 초과',
  NETWORK_TIMEOUT:'연결 또는 응답 시간 초과',
  NETWORK_ERROR:'네트워크 연결 실패',
  RESPONSE_READ:'응답 본문 읽기 실패',
  RESPONSE_JSON:'JSON 응답 형식 오류',
  RESPONSE_SCHEMA:'공고 목록 응답 구조 오류',
  RESPONSE_SIZE:'응답 크기 제한 초과',
  COUNT_MISSING:'원천 전체 건수 누락',
  COUNT_INVALID:'원천 건수 형식 오류',
  COUNT_CHANGED:'수집 중 원천 변경 (전체 건수 변경)',
  COUNT_DUPLICATE:'공고 ID 중복 또는 페이지 반복·누락',
  COUNT_MISMATCH:'원천 전체 건수와 공고 수집 건수 불일치',
  COUNT_RECHECK:'급감한 기업마당 공고의 재조회 ID 불일치',
  COUNT_PAGE:'공고 페이지 번호·건수 불일치',
  COUNT_EMPTY:'공고 0건 반환',
  UNKNOWN:'예상하지 못한 수집 오류'
};
const retryableCodes=new Set(['HTTP_RATE_LIMITED','NETWORK_TIMEOUT','NETWORK_ERROR','RESPONSE_READ','RESPONSE_JSON','RESPONSE_SCHEMA','RESPONSE_SIZE','COUNT_MISSING','COUNT_INVALID','COUNT_CHANGED','COUNT_DUPLICATE','COUNT_MISMATCH','COUNT_PAGE','COUNT_RECHECK','COUNT_EMPTY','UNKNOWN']);
export class CollectionError extends Error {
  constructor(code,details={}){
    const safeCode=Object.hasOwn(messages,code)?code:'UNKNOWN';
    const httpStatus=Number.isInteger(details.httpStatus)&&details.httpStatus>=100&&details.httpStatus<=599?details.httpStatus:undefined;
    super(messages[safeCode]+(httpStatus?' (HTTP '+httpStatus+')':''));
    this.name='CollectionError';this.code=safeCode;
    this.category=safeCode.startsWith('AUTH_')?'auth':safeCode.startsWith('HTTP_')?'http':safeCode.startsWith('NETWORK_')?'network':safeCode.startsWith('RESPONSE_')?'response':safeCode.startsWith('COUNT_')?'count':'unknown';
    this.retryable=retryableCodes.has(safeCode)||(safeCode==='HTTP_ERROR'&&(httpStatus===408||httpStatus>=500));
    if(httpStatus)this.httpStatus=httpStatus;
    for(const key of ['expected','received','page'])if(Number.isSafeInteger(details[key])&&details[key]>=0)this[key]=details[key];
  }
}
export function httpError(status){
  return new CollectionError([401,403].includes(status)?'AUTH_REJECTED':status===429?'HTTP_RATE_LIMITED':'HTTP_ERROR',{httpStatus:status});
}
export function networkError(error){
  return new CollectionError(['TimeoutError','AbortError'].includes(error?.name)?'NETWORK_TIMEOUT':'NETWORK_ERROR');
}
export function safeDiagnostic(error){
  const err=error instanceof CollectionError?error:new CollectionError('UNKNOWN');
  return Object.fromEntries(['code','category','message','retryable','httpStatus','expected','received','page'].filter(key=>err[key]!==undefined).map(key=>[key,err[key]]));
}

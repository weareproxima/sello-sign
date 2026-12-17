using System;
using System.Net.Http.Headers;

namespace Sello.Sign;

/// <summary>Every error the SDK throws.</summary>
public class SelloSignException : Exception
{
    /// <inheritdoc/>
    public SelloSignException(string message, Exception? inner = null) : base(message, inner) { }
}

/// <summary>
/// Sello Sign answered with an error: its status and its problem (RFC 9457), whose <see cref="Type"/> says which
/// one —compare it with <see cref="ProblemTypes"/>— and whose <c>Detail</c> is written for a person, in Spanish.
/// </summary>
public class SelloSignApiException : SelloSignException
{
    /// <inheritdoc/>
    public SelloSignApiException(int statusCode, ApiProblem problem, HttpResponseHeaders? headers)
        : base($"{statusCode} {problem.Title}{(problem.Detail is null ? "" : ": " + problem.Detail)}")
    {
        StatusCode = statusCode;
        Problem = problem;
        Headers = headers;
    }

    /// <summary>The HTTP status.</summary>
    public int StatusCode { get; }

    /// <summary>The whole problem, with the members of a limit's (<c>Limit</c>, <c>AppliesTo</c>, <c>ResetsAt</c>…).</summary>
    public ApiProblem Problem { get; }

    /// <summary>The problem's type: one of <see cref="ProblemTypes"/>, or <c>about:blank</c>.</summary>
    public string Type => Problem.Type;

    /// <summary>The answer's headers.</summary>
    public HttpResponseHeaders? Headers { get; }

    /// <summary>Whether the problem is of <paramref name="type"/>, one of <see cref="ProblemTypes"/>.</summary>
    public bool IsProblem(string type) => Problem.Type == type;
}

/// <summary>Sello Sign couldn't be reached, or the connection dropped.</summary>
public class SelloSignConnectionException : SelloSignException
{
    /// <inheritdoc/>
    public SelloSignConnectionException(string message, Exception? inner = null) : base(message, inner) { }
}

/// <summary>The request took longer than its timeout.</summary>
public class SelloSignTimeoutException : SelloSignConnectionException
{
    /// <inheritdoc/>
    public SelloSignTimeoutException(string message, Exception? inner = null) : base(message, inner) { }
}
